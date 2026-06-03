/**
 * Shared IPC contract between the main and renderer processes.
 *
 * This is the single source of truth for the `window.api` surface. Both the
 * preload bridge and the main-process handlers are typed against `Api` so that
 * a channel cannot be added on one side without the other.
 *
 * Conventions:
 * - All filesystem access, parsing, and Claude calls live in main.
 * - The renderer refers to files by their `relPath` within a bundle, never by
 *   an absolute path (the renderer should not learn the temp extraction dir).
 * - The Claude API key never crosses to the renderer; only `hasApiKey` does.
 */

// ---------------------------------------------------------------------------
// Bundles & files (M1)
// ---------------------------------------------------------------------------

/** Detected high-level category of a file inside a bundle. */
export type FileKind =
  | 'journal' // systemd journal export (syslog-style), e.g. app.log, epee-service.log
  | 'kernel' // kernel ring buffer, e.g. kernel.log
  | 'json' // structured JSON snapshot, e.g. active-streams.json
  | 'text' // plain-text snapshot/report, e.g. self-test-results.txt
  | 'other'

/** A file enumerated from an opened bundle. */
export interface BundleFile {
  /** Path relative to the bundle root, e.g. "epeeservicelogs/app.log". */
  relPath: string
  /** Display name (basename). */
  name: string
  /** Uncompressed size in bytes. */
  size: number
  kind: FileKind
}

/** Result of opening a bundle. */
export interface BundleInfo {
  /** Stable id for this opened bundle (used to scope subsequent calls). */
  id: string
  /** Original .zip path the user selected. */
  sourcePath: string
  /** Basename of the source zip, used for timestamp year resolution. */
  sourceName: string
  /** Files contained in the bundle. */
  files: BundleFile[]
}

// ---------------------------------------------------------------------------
// Parsed log fields (M3)
// ---------------------------------------------------------------------------

export type LogLevel =
  | 'TRACE'
  | 'DEBUG'
  | 'INFO'
  | 'WARN'
  | 'ERROR'
  | 'FATAL'
  | 'UNKNOWN'

/** Structured fields extracted from a single physical log line. */
export interface ParsedFields {
  /** Epoch milliseconds if a wall-clock timestamp was resolved, else null. */
  timestamp: number | null
  /** Raw timestamp text exactly as it appeared (for display). */
  rawTime: string | null
  host: string | null
  /** Process/unit name, e.g. "java", "python3", "systemd". */
  process: string | null
  pid: number | null
  level: LogLevel
  /** Logger/tag/component, e.g. "EpeeService", "IOManager", "utilitydaemon". */
  logger: string | null
  /** Message body after structural fields are stripped. */
  message: string
  /**
   * True when this physical line is a continuation of the previous logical
   * record (e.g. a stack-trace frame or wrapped JSON payload), not a new entry.
   */
  isContinuation: boolean
}

// ---------------------------------------------------------------------------
// Viewer (M2)
// ---------------------------------------------------------------------------

/** A request for a contiguous range of lines from a file. */
export interface LineRangeRequest {
  bundleId: string
  relPath: string
  /** Zero-based line index of the first line to return. */
  start: number
  /** Number of lines to return. */
  count: number
}

/** Metadata about an indexed file. */
export interface FileMeta {
  bundleId: string
  relPath: string
  kind: FileKind
  totalLines: number
  size: number
}

export interface LineRangeResult {
  /** Raw line text for [start, start+count), without trailing newlines. */
  lines: string[]
  /** Parsed fields per line, aligned 1:1 with `lines`. */
  parsed: ParsedFields[]
  /** Total lines in the file (so the viewer can size its scrollbar). */
  totalLines: number
  /** Echoes the requested start, since responses may arrive out of order. */
  start: number
}

/** Progress event emitted while a file is being indexed. */
export interface IndexProgress {
  bundleId: string
  relPath: string
  linesIndexed: number
  bytesRead: number
  size: number
  done: boolean
}

// ---------------------------------------------------------------------------
// Search & filter (M4)
// ---------------------------------------------------------------------------

/** Criteria for searching/filtering a file. A line matches when it satisfies
 *  every *active* criterion (empty text = no text constraint, empty levels =
 *  any level, empty process = any process). */
export interface SearchRequest {
  bundleId: string
  relPath: string
  /** Substring or regex source; empty string means "no text constraint". */
  text: string
  /** Interpret `text` as a regular expression. */
  regex: boolean
  /** Case-insensitive text match. */
  caseInsensitive: boolean
  /** Restrict to these levels; empty = any. */
  levels: LogLevel[]
  /** Substring match against the parsed process name; empty = any. */
  process: string
  /** Restrict to these line categories (signatures); empty = any. */
  categories: string[]
}

export interface SearchResult {
  /** Zero-based indices of matching lines, in ascending order. */
  matches: number[]
  /** True if the match set was capped (more matches exist than returned). */
  truncated: boolean
}

/** A discovered line category (signature) and how many lines match it. */
export interface LogCategory {
  key: string
  count: number
}

/** Request a time-bucketed count series for a file. Mirrors the log filter so
 *  the graph reflects exactly the currently-visible lines. */
export interface TimeSeriesRequest {
  bundleId: string
  relPath: string
  /** Categories to produce one series each; empty = a single combined series. */
  categories: string[]
  // --- same filter fields as SearchRequest ---
  text: string
  regex: boolean
  caseInsensitive: boolean
  levels: LogLevel[]
  process: string
  /** Optional zoom window (epoch ms); restricts + re-buckets to this range. */
  fromMs?: number
  toMs?: number
  /** Bucket width in ms; omit to auto-pick from the (windowed) span. */
  bucketMs?: number
}

/** One named count series aligned to the shared bucket starts. */
export interface CountSeries {
  key: string
  counts: number[]
}

/** A single event for the scatter/timeline view. */
export interface TimeEventPoint {
  /** Epoch ms of the event. */
  t: number
  /** Category (signature) of the line. */
  cat: string
}

export interface TimeEvents {
  events: TimeEventPoint[]
  /** Distinct categories present (the scatter Y rows), in display order. */
  categories: string[]
  /** Total matched timed events (before the cap). */
  total: number
  untimed: number
  /** True if the event list was capped (zoom or filter to see all). */
  capped: boolean
  minMs: number | null
  maxMs: number | null
}

export interface TimeSeriesData {
  /** Chosen bucket width in ms. */
  bucketMs: number
  /** Epoch-ms start of each bucket (x-axis), ascending. */
  bucketStarts: number[]
  series: CountSeries[]
  /** Lines that had a usable wall-clock timestamp (and were bucketed). */
  totalTimed: number
  /** Lines skipped because they have no wall-clock timestamp (kernel uptime, continuations). */
  untimed: number
  /** Earliest/latest timestamps seen (epoch ms), or null if none. */
  minMs: number | null
  maxMs: number | null
}

/** A run of >=2 byte-identical consecutive lines (for collapsing duplicates). */
export interface DupRun {
  /** Zero-based index of the first line in the run. */
  start: number
  /** Number of identical lines (>= 2). */
  len: number
}

/** Fetch specific (possibly non-contiguous) lines, e.g. a filtered result set. */
export interface LinesAtRequest {
  bundleId: string
  relPath: string
  /** Zero-based line indices to fetch. */
  indices: number[]
}

export interface LinesAtResult {
  /** Line text, aligned 1:1 with the requested `indices`. */
  lines: string[]
  parsed: ParsedFields[]
}

// ---------------------------------------------------------------------------
// Claude / AI (M5)
// ---------------------------------------------------------------------------

/** Which auth backend the AI features use. */
export type AuthProvider = 'apiKey' | 'subscription'

/** Non-secret view of AI configuration for the renderer. */
export interface ClaudeSettings {
  /** Whether an API key is stored (the key itself never leaves main). */
  hasApiKey: boolean
  model: string
  /** Active auth provider: pay-per-use API key, or the local Claude CLI subscription. */
  provider: AuthProvider
}

/** Availability of the local `claude` CLI for subscription auth. */
export interface SubscriptionStatus {
  /** True if the `claude` binary was found and reports a version. */
  available: boolean
  /** Human-readable detail (version string, or why it's unavailable). */
  detail: string
}

export type AnalysisMode = 'explain' | 'trace'

/** One turn in a Claude conversation. */
export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
}

/** What slice of the logs Claude may read for a chat turn. */
export type ChatScope =
  | 'selection' // the user's selected lines (+ nearby context)
  | 'filtered' // lines matching the active filter (regex/levels/process/categories)
  | 'file' // the entire active file
  | 'bundle' // any file in the bundle (cross-reference)

/** A multi-turn chat request about the currently open file. */
export interface ChatRequest {
  bundleId: string
  relPath: string
  /** Full conversation so far, ending with the latest user turn. */
  messages: ChatMessage[]
  /** Optional selected lines to attach as context. */
  selection: { startLine: number; endLine: number } | null
  /** What Claude is allowed to read this turn. */
  scope: ChatScope
  /** Allow Claude to use web search. */
  webSearch: boolean
  // Active log filter (used for the 'filtered' scope and shown to Claude).
  text: string
  regex: boolean
  caseInsensitive: boolean
  levels: LogLevel[]
  process: string
  categories: string[]
}

/** Request to analyze a selection of log lines. */
export interface AnalysisRequest {
  bundleId: string
  relPath: string
  /** Inclusive zero-based first selected line. */
  startLine: number
  /** Inclusive zero-based last selected line. */
  endLine: number
  mode: AnalysisMode
}

/** A streamed token chunk for an in-flight analysis. */
export interface AnalysisDelta {
  id: string
  text: string
}

/** Terminal event for an analysis stream. */
export interface AnalysisDone {
  id: string
  /** Present if the analysis failed. */
  error?: string
}

/** Echoed back when an analysis starts, including the context that was sent. */
export interface AnalysisStarted {
  id: string
  /** Human-readable summary of which lines/files were included as context. */
  contextSummary: string
}

// ---------------------------------------------------------------------------
// API surface
// ---------------------------------------------------------------------------

/** The API exposed on `window.api` in the renderer. */
export interface Api {
  /** Liveness/diagnostics check that the IPC bridge is wired up. */
  ping: () => Promise<'pong'>
  /** Process versions, for the about/diagnostics view. */
  getVersions: () => Promise<{ electron: string; chrome: string; node: string; app: string }>

  // M1: bundle ingestion
  /** Show an open dialog and ingest the chosen .zip. Resolves null if cancelled. */
  openBundle: () => Promise<BundleInfo | null>
  /** Ingest a specific .zip path (e.g. from the recent list). */
  openBundlePath: (zipPath: string) => Promise<BundleInfo | null>

  // M2: viewer
  getFileMeta: (bundleId: string, relPath: string) => Promise<FileMeta>
  getLines: (req: LineRangeRequest) => Promise<LineRangeResult>
  /** Subscribe to index-progress events; returns an unsubscribe function. */
  onIndexProgress: (cb: (p: IndexProgress) => void) => () => void

  // M4: search & filter
  searchFile: (req: SearchRequest) => Promise<SearchResult>
  getLinesAt: (req: LinesAtRequest) => Promise<LinesAtResult>
  /** Discover the distinct line categories in a file (sorted by frequency). */
  getCategories: (bundleId: string, relPath: string) => Promise<LogCategory[]>
  /** Find runs of consecutive byte-identical lines (for collapsing duplicates). */
  getDuplicateRuns: (bundleId: string, relPath: string) => Promise<DupRun[]>
  /** Time-bucketed counts per category (or overall) for graphing. */
  getTimeSeries: (req: TimeSeriesRequest) => Promise<TimeSeriesData>
  /** Individual matched events (no bucketing) for the scatter/timeline view. */
  getEvents: (req: TimeSeriesRequest) => Promise<TimeEvents>

  // M5: Claude
  getClaudeSettings: () => Promise<ClaudeSettings>
  /** Store (encrypted) the Anthropic API key. Pass '' to clear it. */
  setApiKey: (key: string) => Promise<ClaudeSettings>
  setModel: (model: string) => Promise<ClaudeSettings>
  /** Switch the active auth provider. */
  setProvider: (provider: AuthProvider) => Promise<ClaudeSettings>
  /** Detect whether the local `claude` CLI is available for subscription auth. */
  checkSubscription: () => Promise<SubscriptionStatus>
  /** Begin a streamed analysis; deltas arrive via onAnalysisDelta. */
  startAnalysis: (req: AnalysisRequest) => Promise<AnalysisStarted>
  /** Begin a streamed chat turn; deltas/done arrive via the same analysis events. */
  startChat: (req: ChatRequest) => Promise<AnalysisStarted>
  onAnalysisDelta: (cb: (d: AnalysisDelta) => void) => () => void
  onAnalysisDone: (cb: (d: AnalysisDone) => void) => () => void
}

/** IPC channel names. Keep in sync with `Api`. */
export const Channels = {
  ping: 'app:ping',
  getVersions: 'app:getVersions',
  openBundle: 'bundle:open',
  openBundlePath: 'bundle:openPath',
  getFileMeta: 'file:getMeta',
  getLines: 'file:getLines',
  indexProgress: 'index:progress',
  searchFile: 'file:search',
  getLinesAt: 'file:getLinesAt',
  getCategories: 'file:getCategories',
  getDuplicateRuns: 'file:getDuplicateRuns',
  getTimeSeries: 'file:getTimeSeries',
  getEvents: 'file:getEvents',
  getClaudeSettings: 'claude:getSettings',
  setApiKey: 'claude:setApiKey',
  setModel: 'claude:setModel',
  setProvider: 'claude:setProvider',
  checkSubscription: 'claude:checkSubscription',
  startAnalysis: 'claude:startAnalysis',
  startChat: 'claude:startChat',
  analysisDelta: 'claude:delta',
  analysisDone: 'claude:done'
} as const
