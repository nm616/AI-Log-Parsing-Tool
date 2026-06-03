import { randomUUID } from 'crypto'
import Anthropic from '@anthropic-ai/sdk'
import type {
  AnalysisRequest,
  AnalysisStarted,
  AnalysisDelta,
  AnalysisDone,
  AnalysisMode,
  ChatRequest,
  LogLevel
} from '@shared/types'
import { getApiKey, getClaudeSettings, getProvider } from './settings'
import { streamViaCli } from './subscription'

/**
 * Claude analysis service. Builds a log-context prompt from a line selection
 * and streams an interpretation back via callbacks. All Claude work — and the
 * API key — stays in the main process.
 */

export interface AnalysisDeps {
  /** Reads raw line text [start, start+count) from a bundle file. Provided by the integrator. */
  readLines: (bundleId: string, relPath: string, start: number, count: number) => Promise<string[]>
}

/** Backend the chat tools call to read/search the logs. Provided by the integrator. */
export interface ChatDeps extends AnalysisDeps {
  /** Search a file; when `applyFilter`, AND with the active filter. */
  searchLogs: (
    bundleId: string,
    relPath: string,
    query: string,
    opts: { regex: boolean; applyFilter: boolean; filter: FilterFields; max: number }
  ) => Promise<{ lines: { n: number; text: string }[]; total: number; truncated: boolean }>
  /** List the files in the bundle (for cross-referencing). */
  listFiles: (bundleId: string) => { relPath: string; kind: string; size: number }[]
  /** Discover categories in a file. */
  getCategories: (bundleId: string, relPath: string) => Promise<{ key: string; count: number }[]>
  /** Absolute extract dir of the bundle (CLI working dir). */
  bundleDir: (bundleId: string) => string | undefined
}

/** The active-filter fields carried on a ChatRequest. */
interface FilterFields {
  text: string
  regex: boolean
  caseInsensitive: boolean
  levels: LogLevel[]
  process: string
  categories: string[]
}

export interface AnalysisCallbacks {
  onDelta: (d: AnalysisDelta) => void
  onDone: (d: AnalysisDone) => void
}

/** Lines of surrounding context to gather around the selection for 'explain'. */
const EXPLAIN_MARGIN = 20
/** Lines of preceding context to gather for 'trace' so Claude can reconstruct the chain. */
const TRACE_PRECEDING = 200
/** Trailing context for 'trace'. */
const TRACE_TRAILING = 20
const MAX_TOKENS = 2000
/** Lines of context gathered around a selection for a chat turn. */
const CHAT_MARGIN = 15

// The stable `TextBlockParam` type in this SDK version predates the
// `cache_control` field, so describe the cacheable system block locally.
type CacheableTextBlock = Anthropic.TextBlockParam & {
  cache_control: { type: 'ephemeral' }
}

function cachedSystemBlock(): CacheableTextBlock {
  return { type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }
}

const BETA_HEADERS = { headers: { 'anthropic-beta': 'prompt-caching-2024-07-31' } }

interface ChatTurn {
  role: 'user' | 'assistant'
  content: string
}

/** Flatten a conversation into a single prompt string for the CLI provider. */
function renderPrompt(messages: ChatTurn[]): string {
  if (messages.length === 1 && messages[0].role === 'user') return messages[0].content
  const transcript = messages
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
    .join('\n\n')
  return `${transcript}\n\nAssistant:`
}

/**
 * Stream a completion through the active provider. The API-key path uses the
 * Anthropic SDK (cached system block + prompt caching); the subscription path
 * shells out to the local `claude` CLI. Both stream via the same callbacks.
 */
function runStream(
  id: string,
  payload: { extraSystem?: string; messages: ChatTurn[] },
  cb: AnalysisCallbacks
): void {
  const model = getClaudeSettings().model

  if (getProvider() === 'subscription') {
    const systemText = payload.extraSystem
      ? `${SYSTEM_PROMPT}\n\n${payload.extraSystem}`
      : SYSTEM_PROMPT
    streamViaCli({ id, model, systemText, prompt: renderPrompt(payload.messages) }, cb)
    return
  }

  // API-key provider.
  const apiKey = getApiKey()
  if (!apiKey) {
    cb.onDone({ id, error: 'No API key configured' })
    return
  }
  void (async () => {
    try {
      const client = new Anthropic({ apiKey })
      const system: Anthropic.TextBlockParam[] = [cachedSystemBlock()]
      if (payload.extraSystem) system.push({ type: 'text', text: payload.extraSystem })
      const stream = client.messages.stream(
        { model, max_tokens: MAX_TOKENS, system, messages: payload.messages },
        BETA_HEADERS
      )
      stream.on('text', (textDelta) => cb.onDelta({ id, text: textDelta }))
      stream.on('error', (err) =>
        cb.onDone({ id, error: err instanceof Error ? err.message : String(err) })
      )
      stream.on('end', () => cb.onDone({ id }))
      await stream.finalMessage()
    } catch (err) {
      cb.onDone({ id, error: err instanceof Error ? err.message : String(err) })
    }
  })()
}

const SYSTEM_PROMPT = `You are an expert at reading diagnostic logs from the AvaSure EPEE device — an embedded-Linux appliance that runs a Java service (EpeeService) alongside Python daemons, C++/native components, and a GStreamer-based media pipeline. Logs are systemd journal exports in syslog style: "<MMM DD HH:MM:SS> <hostname> <process>[<pid>]: <message>". The message body varies: Java app style "LEVEL/Logger:method message" (e.g. "INFO/EpeeService:main ..."), Python daemon style "[LEVEL] component: function: message", and C++/native style with class/file:line and ISO timestamps. Stack traces and JSON payloads span multiple physical lines. There is also a kernel ring buffer (monotonic "[seconds.micros]" uptime) and JSON/text state snapshots.

Be precise and practical. Reference the device subsystems and logger/component names by their real meaning. Quote the specific lines you are reasoning about. Keep output focused and skimmable (short paragraphs and bullet lists). Do not invent log content that was not provided.`

function buildUserPrompt(
  mode: AnalysisMode,
  relPath: string,
  selStart: number,
  selEnd: number,
  ctxStart: number,
  selectedText: string,
  contextText: string
): string {
  // Line numbers shown to the user/Claude are 1-based; internal indices are 0-based.
  const selFromHuman = selStart + 1
  const selToHuman = selEnd + 1
  const ctxFromHuman = ctxStart + 1

  if (mode === 'trace') {
    return `File: ${relPath}
The user wants to TRACE an issue. The selected lines (${selFromHuman}–${selToHuman}) are where the problem surfaces. Use the preceding context to reconstruct the chain of events that led here and identify the most likely root cause.

--- Preceding context (lines ${ctxFromHuman}+) ---
${contextText}
--- Selected line(s) (${selFromHuman}–${selToHuman}) ---
${selectedText}
--- End ---

Provide: (1) a short reconstructed sequence of events, (2) the likely root cause, (3) concrete next steps or things to check.`
  }

  return `File: ${relPath}
Explain what the selected log line(s) mean. Surrounding context is included to help, but focus your explanation on the selection (lines ${selFromHuman}–${selToHuman}).

--- Context (lines ${ctxFromHuman}+) ---
${contextText}
--- Selected line(s) (${selFromHuman}–${selToHuman}) ---
${selectedText}
--- End ---

Explain: what the line(s) report, which subsystem/component emitted them, whether they indicate a problem, and what (if anything) the user should do.`
}

/**
 * Generates an id, builds context, streams the completion via callbacks.
 * Returns immediately after kicking off the stream (the AnalysisStarted with
 * id + contextSummary).
 */
export function startAnalysis(
  req: AnalysisRequest,
  deps: AnalysisDeps,
  cb: AnalysisCallbacks
): AnalysisStarted {
  const id = randomUUID()

  const selStart = Math.max(0, Math.min(req.startLine, req.endLine))
  const selEnd = Math.max(req.startLine, req.endLine)

  const preceding = req.mode === 'trace' ? TRACE_PRECEDING : EXPLAIN_MARGIN
  const trailing = req.mode === 'trace' ? TRACE_TRAILING : EXPLAIN_MARGIN
  const ctxStart = Math.max(0, selStart - preceding)
  const ctxCount = selEnd - ctxStart + 1 + trailing

  const contextSummary =
    req.mode === 'trace'
      ? `Lines ${selStart + 1}–${selEnd + 1} of ${req.relPath} (+${selStart - ctxStart} lines of preceding context)`
      : `Lines ${selStart + 1}–${selEnd + 1} of ${req.relPath} (±${EXPLAIN_MARGIN} lines of context)`

  const started: AnalysisStarted = { id, contextSummary }

  void (async () => {
    try {
      const ctxLines = await deps.readLines(req.bundleId, req.relPath, ctxStart, ctxCount)
      const selOffset = selStart - ctxStart
      const selLen = selEnd - selStart + 1
      const selectedLines = ctxLines.slice(selOffset, selOffset + selLen)

      const numbered = (lines: string[], base: number): string =>
        lines.map((line, i) => `${base + i + 1}: ${line}`).join('\n')

      const userPrompt = buildUserPrompt(
        req.mode,
        req.relPath,
        selStart,
        selEnd,
        ctxStart,
        numbered(selectedLines, selStart),
        numbered(ctxLines, ctxStart)
      )

      runStream(id, { messages: [{ role: 'user', content: userPrompt }] }, cb)
    } catch (err) {
      cb.onDone({ id, error: err instanceof Error ? err.message : String(err) })
    }
  })()

  return started
}

// ---------------------------------------------------------------------------
// Agentic chat: Claude reads the logs via tools, scoped by the user's choice.
// ---------------------------------------------------------------------------

const MAX_TOOL_ITERS = 8
const CHAT_MAX_TOKENS = 4000

function describeFilter(req: ChatRequest): string {
  const parts: string[] = []
  if (req.text) parts.push(`${req.regex ? 'regex' : 'text'} "${req.text}"`)
  if (req.levels.length) parts.push(`levels [${req.levels.join(', ')}]`)
  if (req.process) parts.push(`process contains "${req.process}"`)
  if (req.categories.length)
    parts.push(`categories [${req.categories.slice(0, 8).join(', ')}${req.categories.length > 8 ? ', …' : ''}]`)
  return parts.length ? parts.join(' AND ') : '(no filter active)'
}

/** Build the scope-aware system context for a chat turn. */
async function buildChatContext(req: ChatRequest, deps: ChatDeps): Promise<string> {
  const files = deps.listFiles(req.bundleId)
  const fileList = files
    .map((f) => `  - ${f.relPath} (${f.kind}, ${(f.size / 1024).toFixed(0)} KB)`)
    .join('\n')

  let scopeText: string
  switch (req.scope) {
    case 'selection': {
      let sel = ''
      if (req.selection) {
        const a = Math.max(0, Math.min(req.selection.startLine, req.selection.endLine))
        const b = Math.max(req.selection.startLine, req.selection.endLine)
        const ctxStart = Math.max(0, a - CHAT_MARGIN)
        const lines = await deps.readLines(req.bundleId, req.relPath, ctxStart, b - ctxStart + 1 + CHAT_MARGIN)
        const numbered = lines.map((l, i) => `${ctxStart + i + 1}: ${l}`).join('\n')
        sel = `\nThe user selected lines ${a + 1}–${b + 1}. Surrounding context:\n--- log ---\n${numbered}\n--- end ---`
      }
      scopeText = `SCOPE: the user's selection in "${req.relPath}". Focus there, but you MAY use tools to read/search more of that file if needed.${sel}`
      break
    }
    case 'filtered':
      scopeText = `SCOPE: the FILTERED view of "${req.relPath}". The active filter is: ${describeFilter(req)}. search_logs automatically applies this filter, so only matching lines are returned. Use it to read what the user is currently looking at.`
      break
    case 'file':
      scopeText = `SCOPE: the entire file "${req.relPath}". Use search_logs / read_lines to read any part of it (it may be large — search first, then read ranges).`
      break
    case 'bundle':
      scopeText = `SCOPE: ALL files in the bundle (cross-reference). Use list_files to see them and pass a "file" argument to the tools to read across files.`
      break
  }

  return (
    `${scopeText}\n\nFiles in this bundle:\n${fileList}\n\n` +
    `Use tools to gather evidence before answering; quote specific lines (with line numbers and file). ` +
    (req.webSearch
      ? `You may use web_search for external references (errors, protocols, CVEs). `
      : `Web search is disabled for this turn. `) +
    `A semantic/RAG search tool exists but the index is not built yet.`
  )
}

/** JSON-schema tool definitions for the API provider. */
function chatTools(webSearch: boolean): Anthropic.Tool[] {
  const tools: Anthropic.Tool[] = [
    {
      name: 'search_logs',
      description:
        'Search a log file for lines matching a query (substring, or regex if regex=true). Returns matching line numbers and text (capped). In filtered scope the active filter is also applied.',
      input_schema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search text or regular expression.' },
          regex: { type: 'boolean', description: 'Treat query as a regex (default false).' },
          file: { type: 'string', description: 'Bundle-relative path; defaults to the active file.' },
          max: { type: 'number', description: 'Max matches to return (default 80, cap 200).' }
        },
        required: ['query']
      }
    },
    {
      name: 'read_lines',
      description: 'Read a contiguous range of raw lines from a log file (1-based line numbers shown).',
      input_schema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Bundle-relative path; defaults to the active file.' },
          start: { type: 'number', description: 'Zero-based first line.' },
          count: { type: 'number', description: 'How many lines (cap 400).' }
        },
        required: ['start', 'count']
      }
    },
    {
      name: 'list_files',
      description: 'List the files in the bundle with their kind and size.',
      input_schema: { type: 'object', properties: {} }
    },
    {
      name: 'get_categories',
      description: 'List the distinct line categories (signatures) in a file with counts.',
      input_schema: {
        type: 'object',
        properties: { file: { type: 'string', description: 'Defaults to the active file.' } }
      }
    },
    {
      name: 'semantic_search',
      description:
        'Semantic/RAG search over the logs. NOTE: the index is not yet built; this returns a notice. Prefer search_logs.',
      input_schema: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query']
      }
    }
  ]
  if (webSearch) {
    // Anthropic server-side web search tool. The SDK 0.32 types predate it, so
    // describe it as a raw object; the API runs it and returns results inline.
    tools.push({
      type: 'web_search_20250305',
      name: 'web_search',
      max_uses: 5
    } as unknown as Anthropic.Tool)
  }
  return tools
}

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback
}
function asNumber(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/** Execute one of our custom tools and return a text result for Claude. */
async function execChatTool(
  name: string,
  input: Record<string, unknown>,
  req: ChatRequest,
  deps: ChatDeps
): Promise<string> {
  switch (name) {
    case 'search_logs': {
      const file = asString(input.file) || req.relPath
      const max = Math.min(asNumber(input.max, 80), 200)
      const res = await deps.searchLogs(req.bundleId, file, asString(input.query), {
        regex: Boolean(input.regex),
        applyFilter: req.scope === 'filtered',
        filter: req,
        max
      })
      if (res.total === 0) return `No matches in ${file}.`
      const body = res.lines.map((l) => `${l.n + 1}: ${l.text}`).join('\n')
      return `${res.total} match(es) in ${file}${res.truncated ? ` (showing first ${res.lines.length})` : ''}:\n${body}`
    }
    case 'read_lines': {
      const file = asString(input.file) || req.relPath
      const start = Math.max(0, asNumber(input.start, 0))
      const count = Math.min(asNumber(input.count, 100), 400)
      const lines = await deps.readLines(req.bundleId, file, start, count)
      if (lines.length === 0) return `No lines at ${start} in ${file}.`
      return `${file} lines ${start + 1}–${start + lines.length}:\n${lines.map((l, i) => `${start + i + 1}: ${l}`).join('\n')}`
    }
    case 'list_files': {
      const files = deps.listFiles(req.bundleId)
      return files.map((f) => `${f.relPath}\t${f.kind}\t${(f.size / 1024).toFixed(0)} KB`).join('\n')
    }
    case 'get_categories': {
      const file = asString(input.file) || req.relPath
      const cats = await deps.getCategories(req.bundleId, file)
      return cats
        .slice(0, 100)
        .map((c) => `${c.count}\t${c.key}`)
        .join('\n')
    }
    case 'semantic_search':
      return 'The semantic/RAG index is not yet available. Use search_logs and read_lines instead.'
    default:
      return `Unknown tool: ${name}`
  }
}

/** API-key provider: agentic loop with tool use. */
async function runApiAgentic(
  id: string,
  req: ChatRequest,
  deps: ChatDeps,
  contextText: string,
  cb: AnalysisCallbacks
): Promise<void> {
  const apiKey = getApiKey()
  if (!apiKey) {
    cb.onDone({ id, error: 'No API key configured' })
    return
  }
  const client = new Anthropic({ apiKey })
  const model = getClaudeSettings().model
  const tools = chatTools(req.webSearch)
  const messages: Anthropic.MessageParam[] = req.messages.map((m) => ({
    role: m.role,
    content: m.content
  }))

  try {
    for (let iter = 0; iter < MAX_TOOL_ITERS; iter++) {
      const stream = client.messages.stream(
        {
          model,
          max_tokens: CHAT_MAX_TOKENS,
          system: [cachedSystemBlock(), { type: 'text', text: contextText }],
          tools,
          messages
        },
        BETA_HEADERS
      )
      stream.on('text', (t) => cb.onDelta({ id, text: t }))
      const final = await stream.finalMessage()

      // Only our custom tools pause for local execution; server tools (web_search)
      // are handled by the API and won't appear as 'tool_use'.
      const toolUses = final.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use'
      )
      if (toolUses.length === 0) {
        cb.onDone({ id })
        return
      }

      messages.push({ role: 'assistant', content: final.content })
      const results: Anthropic.ToolResultBlockParam[] = []
      for (const tu of toolUses) {
        cb.onDelta({ id, text: `\n_[${tu.name}…]_\n` })
        let out: string
        try {
          out = await execChatTool(tu.name, tu.input as Record<string, unknown>, req, deps)
        } catch (e) {
          out = `Error: ${e instanceof Error ? e.message : String(e)}`
        }
        results.push({ type: 'tool_result', tool_use_id: tu.id, content: out })
      }
      messages.push({ role: 'user', content: results })
    }
    cb.onDelta({ id, text: '\n_[reached tool limit]_' })
    cb.onDone({ id })
  } catch (err) {
    cb.onDone({ id, error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * Multi-turn, tool-using chat. Claude reads the logs on demand (search/read/
 * list/categories, optional web search), scoped by `req.scope`. The API-key
 * provider runs an explicit tool loop; the subscription provider runs the
 * `claude` CLI in the bundle's extract dir with Read/Grep/Glob enabled so it
 * inspects the files natively.
 */
export function startChat(req: ChatRequest, deps: ChatDeps, cb: AnalysisCallbacks): AnalysisStarted {
  const id = randomUUID()
  const scopeLabels: Record<ChatRequest['scope'], string> = {
    selection: 'selection',
    filtered: 'filtered view',
    file: req.relPath,
    bundle: 'all loaded files'
  }
  const started: AnalysisStarted = {
    id,
    contextSummary: `Chat · scope: ${scopeLabels[req.scope]}${req.webSearch ? ' · web' : ''}`
  }

  if (req.messages.length === 0) {
    cb.onDone({ id, error: 'No message to send' })
    return started
  }

  void (async () => {
    try {
      const contextText = await buildChatContext(req, deps)
      if (getProvider() === 'subscription') {
        const tools = ['Read', 'Grep', 'Glob', ...(req.webSearch ? ['WebSearch'] : [])]
        streamViaCli(
          {
            id,
            model: getClaudeSettings().model,
            systemText: `${SYSTEM_PROMPT}\n\n${contextText}\n\nThe bundle's log files are in your current working directory — use Grep/Glob/Read to inspect them.`,
            prompt: renderPrompt(req.messages),
            cwd: deps.bundleDir(req.bundleId),
            allowedTools: tools
          },
          cb
        )
      } else {
        await runApiAgentic(id, req, deps, contextText, cb)
      }
    } catch (err) {
      cb.onDone({ id, error: err instanceof Error ? err.message : String(err) })
    }
  })()

  return started
}
