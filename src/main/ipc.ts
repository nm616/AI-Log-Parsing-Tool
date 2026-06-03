import { app, ipcMain, BrowserWindow, webContents } from 'electron'
import { promises as fsp } from 'fs'
import { Channels } from '@shared/types'
import type {
  FileMeta,
  IndexProgress,
  LineRangeRequest,
  LineRangeResult,
  LinesAtRequest,
  LinesAtResult,
  DupRun,
  LogCategory,
  SearchRequest,
  SearchResult,
  TimeEvents,
  TimeSeriesData,
  TimeSeriesRequest
} from '@shared/types'
import { BundleService } from './services/bundle'
import { Indexer } from './services/indexer'
import { makeParserContext, createLineParser, categorize, type ParserContext } from './parsers'
import { buildTimeSeries, type TimedCache } from './services/timeseries'
import { buildMatcher, type FilterCriteria } from './services/filter'
import { getClaudeSettings, setApiKey, setModel, setProvider } from './services/settings'
import { startAnalysis, startChat } from './services/claude'
import { detectClaudeCli } from './services/subscription'
import type { AnalysisRequest, AuthProvider, ChatRequest } from '@shared/types'

const bundles = new BundleService()
const indexer = new Indexer()

// Discovered categories per file (`${bundleId}::${relPath}`) — files are
// immutable once extracted, so this is computed once and reused.
const categoryCache = new Map<string, LogCategory[]>()
const dupRunCache = new Map<string, DupRun[]>()
// Matched timed events grouped by category, keyed by filter criteria — so the
// graph can re-bucket / re-window without re-scanning, and follows the filter.
const matchedCache = new Map<string, TimedCache>()
const MATCHED_CACHE_MAX = 6

// One parser context per bundle (resolves the timestamp base year from the
// bundle name). Created lazily on first access.
const parserCtx = new Map<string, ParserContext>()
function ctxFor(bundleId: string): ParserContext {
  let ctx = parserCtx.get(bundleId)
  if (!ctx) {
    const sourceName = bundles.getInfo(bundleId)?.sourceName ?? ''
    ctx = makeParserContext({ sourceName })
    parserCtx.set(bundleId, ctx)
  }
  return ctx
}

/** Ensure a file is indexed (no progress reporting) — used by chat tools. */
async function ensureIndexedQuiet(bundleId: string, relPath: string): Promise<void> {
  const abs = bundles.resolvePath(bundleId, relPath)
  if (!abs) throw new Error(`Unknown file: ${relPath}`)
  await indexer.index(bundleId, relPath, abs)
}

/** Compute (and cache) the distinct categories of a file. */
async function computeCategories(bundleId: string, relPath: string): Promise<LogCategory[]> {
  const cacheKey = `${bundleId}::${relPath}`
  const cached = categoryCache.get(cacheKey)
  if (cached) return cached
  const absPath = bundles.resolvePath(bundleId, relPath)
  if (!absPath) throw new Error(`Unknown file: ${relPath}`)
  const parser = createLineParser(bundles.getKind(bundleId, relPath), ctxFor(bundleId))
  const counts = new Map<string, number>()
  await indexer.scanFile(absPath, (_index, text) => {
    const key = categorize(parser.parse(text))
    counts.set(key, (counts.get(key) ?? 0) + 1)
  })
  const result: LogCategory[] = [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count)
  categoryCache.set(cacheKey, result)
  return result
}

/** Find runs of >=2 byte-identical consecutive lines (cached per file). */
async function computeDupRuns(bundleId: string, relPath: string): Promise<DupRun[]> {
  const cacheKey = `${bundleId}::${relPath}`
  const cached = dupRunCache.get(cacheKey)
  if (cached) return cached
  const absPath = bundles.resolvePath(bundleId, relPath)
  if (!absPath) throw new Error(`Unknown file: ${relPath}`)
  const runs: DupRun[] = []
  let prev: string | null = null
  let runStart = 0
  let runLen = 0
  await indexer.scanFile(absPath, (i, text) => {
    if (prev !== null && text === prev) {
      runLen++
    } else {
      if (runLen >= 2) runs.push({ start: runStart, len: runLen })
      runStart = i
      runLen = 1
    }
    prev = text
  })
  if (runLen >= 2) runs.push({ start: runStart, len: runLen })
  dupRunCache.set(cacheKey, runs)
  return runs
}

/** Search a file; when `applyFilter`, AND the active filter with the query. */
async function searchLogsFor(
  bundleId: string,
  relPath: string,
  query: string,
  opts: { regex: boolean; applyFilter: boolean; filter: FilterCriteria; max: number }
): Promise<{ lines: { n: number; text: string }[]; total: number; truncated: boolean }> {
  const absPath = bundles.resolvePath(bundleId, relPath)
  if (!absPath) throw new Error(`Unknown file: ${relPath}`)
  const qMatcher = buildMatcher({
    text: query,
    regex: opts.regex,
    caseInsensitive: true,
    levels: [],
    process: '',
    categories: []
  })
  const fMatcher = opts.applyFilter ? buildMatcher(opts.filter) : null
  const parser =
    qMatcher.needsParse || fMatcher?.needsParse
      ? createLineParser(bundles.getKind(bundleId, relPath), ctxFor(bundleId))
      : null
  const lines: { n: number; text: string }[] = []
  let total = 0
  let truncated = false
  await indexer.scanFile(absPath, (i, text) => {
    const f = parser ? parser.parse(text) : null
    if (!qMatcher.test(text, f)) return
    if (fMatcher && !fMatcher.test(text, f)) return
    total++
    if (lines.length < opts.max) lines.push({ n: i, text })
    else truncated = true
  })
  return { lines, total, truncated }
}

/**
 * Build (and cache) the timed-events collection for the lines matching a graph
 * request's filter, grouped by category. Keyed by the filter criteria so
 * changing only the bucket size or zoom window reuses it (no re-scan); changing
 * the filter rescans. Lines without a wall-clock timestamp are counted as
 * `untimed` among the matching lines.
 */
async function ensureMatchedCache(req: TimeSeriesRequest): Promise<TimedCache> {
  const key = JSON.stringify({
    b: req.bundleId,
    r: req.relPath,
    t: req.text,
    rx: req.regex,
    ci: req.caseInsensitive,
    lv: req.levels,
    p: req.process,
    c: req.categories
  })
  const cached = matchedCache.get(key)
  if (cached) return cached

  const absPath = bundles.resolvePath(req.bundleId, req.relPath)
  if (!absPath) throw new Error(`Unknown file: ${req.relPath}`)

  const matcher = buildMatcher(req)
  const parser = createLineParser(bundles.getKind(req.bundleId, req.relPath), ctxFor(req.bundleId))
  const byCategory = new Map<string, number[]>()
  let untimed = 0
  let min = Infinity
  let max = -Infinity
  let total = 0

  await indexer.scanFile(absPath, (_index, text) => {
    const f = parser.parse(text)
    if (!matcher.test(text, f)) return
    if (f.timestamp === null) {
      untimed++
      return
    }
    const cat = categorize(f)
    let arr = byCategory.get(cat)
    if (!arr) {
      arr = []
      byCategory.set(cat, arr)
    }
    arr.push(f.timestamp)
    if (f.timestamp < min) min = f.timestamp
    if (f.timestamp > max) max = f.timestamp
    total++
  })

  const cache: TimedCache = {
    byCategory,
    untimed,
    min: total ? min : 0,
    max: total ? max : 0,
    total
  }
  // Bound the cache (drop oldest) so repeated filter tweaks don't grow unbounded.
  if (matchedCache.size >= MATCHED_CACHE_MAX) {
    const oldest = matchedCache.keys().next().value
    if (oldest !== undefined) matchedCache.delete(oldest)
  }
  matchedCache.set(key, cache)
  return cache
}

/** Index a file if needed, streaming progress to the requesting renderer. */
async function ensureIndexed(
  bundleId: string,
  relPath: string,
  senderId: number
): Promise<void> {
  const absPath = bundles.resolvePath(bundleId, relPath)
  if (!absPath) throw new Error(`Unknown file: ${relPath}`)
  await indexer.index(bundleId, relPath, absPath, (e) => {
    const wc = webContents.fromId(senderId)
    if (!wc || wc.isDestroyed()) return
    const payload: IndexProgress = {
      bundleId,
      relPath,
      linesIndexed: e.linesIndexed,
      bytesRead: e.bytesRead,
      size: e.size,
      done: e.done
    }
    wc.send(Channels.indexProgress, payload)
  })
}

/**
 * Registers all main-process IPC handlers. Channels are added here as
 * milestones land; the renderer reaches them only through the typed
 * `window.api` bridge defined in the preload.
 */
export function registerIpcHandlers(): void {
  ipcMain.handle(Channels.ping, () => 'pong' as const)

  ipcMain.handle(Channels.getVersions, () => ({
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    app: app.getVersion()
  }))

  // --- M1: bundle ingestion ---
  ipcMain.handle(Channels.openBundle, (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    return bundles.openViaDialog(window)
  })

  ipcMain.handle(Channels.openBundlePath, async (_event, zipPath: string) => {
    try {
      await fsp.access(zipPath)
    } catch {
      throw new Error(`File no longer exists: ${zipPath}`)
    }
    return bundles.openPath(zipPath)
  })

  // --- M2: viewer ---
  ipcMain.handle(
    Channels.getFileMeta,
    async (event, bundleId: string, relPath: string): Promise<FileMeta> => {
      await ensureIndexed(bundleId, relPath, event.sender.id)
      return {
        bundleId,
        relPath,
        kind: bundles.getKind(bundleId, relPath),
        totalLines: indexer.getTotalLines(bundleId, relPath),
        size: bundles.getInfo(bundleId)?.files.find((f) => f.relPath === relPath)?.size ?? 0
      }
    }
  )

  ipcMain.handle(
    Channels.getLines,
    async (event, req: LineRangeRequest): Promise<LineRangeResult> => {
      await ensureIndexed(req.bundleId, req.relPath, event.sender.id)
      const { lines, totalLines, start } = await indexer.getLines(
        req.bundleId,
        req.relPath,
        req.start,
        req.count
      )
      // A fresh per-window parser: per-line fields (level/logger/process) and
      // continuation are self-contained; only cross-Dec/Jan year rollover can
      // be slightly off for a window that doesn't include the file's start.
      const parser = createLineParser(bundles.getKind(req.bundleId, req.relPath), ctxFor(req.bundleId))
      return { lines, parsed: lines.map((l) => parser.parse(l)), totalLines, start }
    }
  )

  // --- M4: search & filter ---
  ipcMain.handle(Channels.searchFile, async (_event, req: SearchRequest): Promise<SearchResult> => {
    const absPath = bundles.resolvePath(req.bundleId, req.relPath)
    if (!absPath) throw new Error(`Unknown file: ${req.relPath}`)

    const MAX = 200_000
    const matcher = buildMatcher(req)
    const parser = matcher.needsParse
      ? createLineParser(bundles.getKind(req.bundleId, req.relPath), ctxFor(req.bundleId))
      : null

    const matches: number[] = []
    let truncated = false
    await indexer.scanFile(absPath, (index, text) => {
      if (matches.length >= MAX) {
        truncated = true
        return
      }
      if (matcher.test(text, parser ? parser.parse(text) : null)) matches.push(index)
    })
    return { matches, truncated }
  })

  ipcMain.handle(Channels.getLinesAt, async (_event, req: LinesAtRequest): Promise<LinesAtResult> => {
    const texts = await indexer.getLinesAt(req.bundleId, req.relPath, req.indices)
    const parser = createLineParser(bundles.getKind(req.bundleId, req.relPath), ctxFor(req.bundleId))
    return { lines: texts, parsed: texts.map((l) => parser.parse(l)) }
  })

  ipcMain.handle(
    Channels.getCategories,
    (_event, bundleId: string, relPath: string): Promise<LogCategory[]> =>
      computeCategories(bundleId, relPath)
  )

  ipcMain.handle(
    Channels.getDuplicateRuns,
    (_event, bundleId: string, relPath: string): Promise<DupRun[]> =>
      computeDupRuns(bundleId, relPath)
  )

  ipcMain.handle(
    Channels.getTimeSeries,
    async (_event, req: TimeSeriesRequest): Promise<TimeSeriesData> => {
      const cache = await ensureMatchedCache(req)
      const filtered =
        req.text.length > 0 ||
        req.levels.length > 0 ||
        req.process.trim().length > 0 ||
        req.categories.length > 0
      return buildTimeSeries(cache, req.categories, {
        bucketMs: req.bucketMs,
        fromMs: req.fromMs,
        toMs: req.toMs,
        combinedLabel: filtered ? 'Matching events' : 'All events'
      })
    }
  )

  ipcMain.handle(Channels.getEvents, async (_event, req: TimeSeriesRequest): Promise<TimeEvents> => {
    const MAX_EVENTS = 20_000
    const cache = await ensureMatchedCache(req)
    const lo = req.fromMs ?? cache.min
    const hi = req.toMs ?? cache.max

    // Which categories become scatter rows: the selected ones, else the most
    // frequent matched categories (cap rows so the chart stays readable).
    const cats =
      req.categories.length > 0
        ? req.categories.filter((c) => cache.byCategory.has(c))
        : [...cache.byCategory.entries()]
            .sort((a, b) => b[1].length - a[1].length)
            .slice(0, 12)
            .map(([k]) => k)

    const events: { t: number; cat: string }[] = []
    let capped = false
    for (const cat of cats) {
      for (const t of cache.byCategory.get(cat) ?? []) {
        if (t < lo || t > hi) continue
        if (events.length >= MAX_EVENTS) {
          capped = true
          break
        }
        events.push({ t, cat })
      }
      if (capped) break
    }
    events.sort((a, b) => a.t - b.t)

    return {
      events,
      categories: cats,
      total: cache.total,
      untimed: cache.untimed,
      capped,
      minMs: cache.total ? lo : null,
      maxMs: cache.total ? hi : null
    }
  })

  // --- M5: Claude ---
  ipcMain.handle(Channels.getClaudeSettings, () => getClaudeSettings())
  ipcMain.handle(Channels.setApiKey, (_event, key: string) => setApiKey(key))
  ipcMain.handle(Channels.setModel, (_event, model: string) => setModel(model))
  ipcMain.handle(Channels.setProvider, (_event, provider: AuthProvider) => setProvider(provider))
  ipcMain.handle(Channels.checkSubscription, () => detectClaudeCli())

  const analysisDeps = {
    readLines: (bundleId: string, relPath: string, start: number, count: number) =>
      indexer.readLines(bundleId, relPath, start, count)
  }
  // Chat tools: read/search any file, list files, categories, and the extract dir.
  const chatDeps = {
    readLines: async (bundleId: string, relPath: string, start: number, count: number) => {
      await ensureIndexedQuiet(bundleId, relPath)
      return indexer.readLines(bundleId, relPath, start, count)
    },
    searchLogs: searchLogsFor,
    listFiles: (bundleId: string) =>
      (bundles.getInfo(bundleId)?.files ?? []).map((f) => ({
        relPath: f.relPath,
        kind: f.kind,
        size: f.size
      })),
    getCategories: computeCategories,
    bundleDir: (bundleId: string) => bundles.getExtractDir(bundleId)
  }
  const forwarder = (senderId: number): { onDelta: (d: unknown) => void; onDone: (d: unknown) => void } => {
    const send = (channel: string, payload: unknown): void => {
      const wc = webContents.fromId(senderId)
      if (wc && !wc.isDestroyed()) wc.send(channel, payload)
    }
    return {
      onDelta: (d) => send(Channels.analysisDelta, d),
      onDone: (d) => send(Channels.analysisDone, d)
    }
  }

  ipcMain.handle(Channels.startAnalysis, (event, req: AnalysisRequest) =>
    startAnalysis(req, analysisDeps, forwarder(event.sender.id))
  )

  ipcMain.handle(Channels.startChat, (event, req: ChatRequest) =>
    startChat(req, chatDeps, forwarder(event.sender.id))
  )
}

/** Clean up extracted bundle temp dirs on quit. */
export function disposeIpc(): Promise<void> {
  return bundles.closeAll()
}
