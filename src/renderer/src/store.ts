import { create } from 'zustand'
import type { BundleInfo, LogCategory, LogLevel } from '@shared/types'

export interface LineSelection {
  startLine: number
  endLine: number
}

export interface SearchState {
  text: string
  regex: boolean
  caseInsensitive: boolean
  levels: LogLevel[]
  process: string
  /** Selected line categories (signatures) to restrict to. */
  categories: string[]
  /** When true, the viewer shows only matching lines. */
  filterMode: boolean
  /** Result line indices; null until a search has been run. */
  matches: number[] | null
  /** Index into `matches` for next/prev navigation (full-view mode). */
  cursor: number
  truncated: boolean
  busy: boolean
  error: string | null
  /** Bumped to ask the viewer to scroll to `scrollTarget`. */
  scrollNonce: number
  scrollTarget: number | null
  /** Bumped whenever a search/filter is *applied* (so the graph can track it). */
  appliedNonce: number
}

const emptySearch: SearchState = {
  text: '',
  regex: false,
  caseInsensitive: true,
  levels: [],
  process: '',
  categories: [],
  filterMode: false,
  matches: null,
  cursor: 0,
  truncated: false,
  busy: false,
  error: null,
  scrollNonce: 0,
  scrollTarget: null,
  appliedNonce: 0
}

const RECENTS_KEY = 'ai-log-parser.recents'
const RECENTS_MAX = 8

export interface RecentBundle {
  path: string
  name: string
}

/** A remembered search query (filter history). */
export interface HistoryEntry {
  text: string
  regex: boolean
  caseInsensitive: boolean
}
const HISTORY_MAX = 25

function loadRecents(): RecentBundle[] {
  try {
    const raw = localStorage.getItem(RECENTS_KEY)
    return raw ? (JSON.parse(raw) as RecentBundle[]) : []
  } catch {
    return []
  }
}

function saveRecents(recents: RecentBundle[]): void {
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(recents))
  } catch {
    /* ignore quota/serialization errors */
  }
}

const TREE_WIDTH_KEY = 'ai-log-parser.treeWidth'
const BOOKMARKS_KEY = 'ai-log-parser.bookmarks'
const EDITS_KEY = 'ai-log-parser.edits'
const TIMEZONE_KEY = 'ai-log-parser.timezone'
const HISTORY_KEY = 'ai-log-parser.searchHistory'
const RESULTS_PANEL_KEY = 'ai-log-parser.resultsPanel'
const RESULTS_HEIGHT_KEY = 'ai-log-parser.resultsHeight'

/** Stable per-file key for bookmark/edit maps. */
export function fileKey(bundleId: string, relPath: string): string {
  return `${bundleId}::${relPath}`
}

function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function saveJSON(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* ignore */
  }
}

interface AppState {
  bundle: BundleInfo | null
  activeFile: string | null
  selection: LineSelection | null
  opening: boolean
  error: string | null
  recents: RecentBundle[]
  search: SearchState
  /** Distinct categories discovered in the active file (null = not loaded). */
  categoryList: LogCategory[] | null
  categoryListBusy: boolean
  /** Show the time-series graph instead of the log viewer. */
  graphMode: boolean
  /** Collapse runs of consecutive duplicate lines in the viewer. */
  collapseDupes: boolean
  /** Width of the left file-tree sidebar, in px. */
  treeWidth: number
  /** fileKey -> sorted bookmarked line indices. */
  bookmarks: Record<string, number[]>
  /** fileKey -> { lineIndex: editedText }. In-memory + persisted overrides. */
  edits: Record<string, Record<number, string>>
  /** Timezone to display log timestamps in ('UTC', 'local', or an IANA zone). */
  timezone: string
  /** Recent search queries (most recent first). */
  searchHistory: HistoryEntry[]
  /** Show the Notepad++-style results pane (split) when a search has matches. */
  resultsPanel: boolean
  /** Height of the results pane, in px. */
  resultsHeight: number

  openBundle: () => Promise<void>
  openRecent: (path: string) => Promise<void>
  selectFile: (relPath: string) => void
  setSelection: (sel: LineSelection | null) => void
  dismissError: () => void
  setTreeWidth: (w: number) => void
  toggleBookmark: (key: string, line: number) => void
  setLineEdit: (key: string, line: number, text: string) => void
  setTimezone: (tz: string) => void

  updateSearch: (partial: Partial<SearchState>) => void
  runSearch: () => Promise<void>
  clearSearch: () => void
  stepMatch: (dir: 1 | -1) => void
  loadCategories: () => Promise<void>
  setGraphMode: (on: boolean) => void
  setCollapseDupes: (on: boolean) => void
  applyHistory: (entry: HistoryEntry) => Promise<void>
  clearHistory: () => void
  setResultsPanel: (on: boolean) => void
  setResultsHeight: (h: number) => void
  /** Jump the main viewer to a line (scroll + select); used by the results pane. */
  jumpToLine: (line: number) => void
}

function applyOpened(
  set: (partial: Partial<AppState>) => void,
  get: () => AppState,
  bundle: BundleInfo
): void {
  const preferred =
    bundle.files.find((f) => f.name === 'app.log')?.relPath ??
    bundle.files.find((f) => f.kind === 'journal')?.relPath ??
    bundle.files[0]?.relPath ??
    null
  const recent: RecentBundle = { path: bundle.sourcePath, name: bundle.sourceName }
  const recents = [recent, ...get().recents.filter((r) => r.path !== recent.path)].slice(
    0,
    RECENTS_MAX
  )
  saveRecents(recents)
  set({
    bundle,
    activeFile: preferred,
    selection: null,
    search: { ...emptySearch },
    recents,
    categoryList: null,
    categoryListBusy: false
  })
}

export const useStore = create<AppState>((set, get) => ({
  bundle: null,
  activeFile: null,
  selection: null,
  opening: false,
  error: null,
  recents: loadRecents(),
  search: { ...emptySearch },
  categoryList: null,
  categoryListBusy: false,
  graphMode: false,
  setGraphMode: (on) => set({ graphMode: on }),
  collapseDupes: false,
  setCollapseDupes: (on) => set({ collapseDupes: on }),
  treeWidth: loadJSON<number>(TREE_WIDTH_KEY, 240),
  bookmarks: loadJSON<Record<string, number[]>>(BOOKMARKS_KEY, {}),
  edits: loadJSON<Record<string, Record<number, string>>>(EDITS_KEY, {}),
  timezone: loadJSON<string>(TIMEZONE_KEY, 'UTC'),
  searchHistory: loadJSON<HistoryEntry[]>(HISTORY_KEY, []),
  resultsPanel: loadJSON<boolean>(RESULTS_PANEL_KEY, true),
  resultsHeight: loadJSON<number>(RESULTS_HEIGHT_KEY, 220),

  applyHistory: async (entry) => {
    set({ search: { ...get().search, ...entry } })
    await get().runSearch()
  },
  clearHistory: () => {
    saveJSON(HISTORY_KEY, [])
    set({ searchHistory: [] })
  },
  setResultsPanel: (on) => {
    saveJSON(RESULTS_PANEL_KEY, on)
    set({ resultsPanel: on })
  },
  setResultsHeight: (h) => {
    const clamped = Math.min(800, Math.max(80, Math.round(h)))
    saveJSON(RESULTS_HEIGHT_KEY, clamped)
    set({ resultsHeight: clamped })
  },
  jumpToLine: (line) => {
    const s = get().search
    const idx = s.matches ? s.matches.indexOf(line) : -1
    set({
      selection: { startLine: line, endLine: line },
      search: {
        ...s,
        scrollTarget: line,
        scrollNonce: s.scrollNonce + 1,
        cursor: idx >= 0 ? idx : s.cursor
      }
    })
  },

  setTimezone: (tz) => {
    saveJSON(TIMEZONE_KEY, tz)
    set({ timezone: tz })
  },

  setTreeWidth: (w) => {
    const clamped = Math.min(560, Math.max(140, Math.round(w)))
    saveJSON(TREE_WIDTH_KEY, clamped)
    set({ treeWidth: clamped })
  },

  toggleBookmark: (key, line) => {
    const current = get().bookmarks[key] ?? []
    const next = current.includes(line)
      ? current.filter((l) => l !== line)
      : [...current, line].sort((a, b) => a - b)
    const bookmarks = { ...get().bookmarks, [key]: next }
    saveJSON(BOOKMARKS_KEY, bookmarks)
    set({ bookmarks })
  },

  setLineEdit: (key, line, text) => {
    const forFile = { ...(get().edits[key] ?? {}), [line]: text }
    const edits = { ...get().edits, [key]: forFile }
    saveJSON(EDITS_KEY, edits)
    set({ edits })
  },

  openBundle: async () => {
    set({ opening: true, error: null })
    try {
      const bundle = await window.api.openBundle()
      if (bundle) applyOpened(set, get, bundle)
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) })
    } finally {
      set({ opening: false })
    }
  },

  openRecent: async (path) => {
    set({ opening: true, error: null })
    try {
      const bundle = await window.api.openBundlePath(path)
      if (bundle) applyOpened(set, get, bundle)
    } catch (err) {
      // Drop a stale entry so it doesn't linger after the file moved/was deleted.
      const recents = get().recents.filter((r) => r.path !== path)
      saveRecents(recents)
      set({ error: err instanceof Error ? err.message : String(err), recents })
    } finally {
      set({ opening: false })
    }
  },

  selectFile: (relPath) =>
    set({
      activeFile: relPath,
      selection: null,
      search: { ...emptySearch },
      categoryList: null,
      categoryListBusy: false
    }),
  setSelection: (selection) => set({ selection }),
  dismissError: () => set({ error: null }),

  updateSearch: (partial) => set({ search: { ...get().search, ...partial } }),

  runSearch: async () => {
    const { bundle, activeFile, search } = get()
    if (!bundle || !activeFile) return
    const hasCriteria =
      search.text.length > 0 ||
      search.levels.length > 0 ||
      search.process.trim().length > 0 ||
      search.categories.length > 0
    if (!hasCriteria) {
      set({
        search: {
          ...search,
          matches: null,
          truncated: false,
          error: null,
          appliedNonce: search.appliedNonce + 1
        }
      })
      return
    }
    set({ search: { ...search, busy: true, error: null } })
    try {
      const res = await window.api.searchFile({
        bundleId: bundle.id,
        relPath: activeFile,
        text: search.text,
        regex: search.regex,
        caseInsensitive: search.caseInsensitive,
        levels: search.levels,
        process: search.process,
        categories: search.categories
      })
      const cur = get().search
      // Record the typed query in filter history (dedup, most-recent first).
      let searchHistory = get().searchHistory
      if (cur.text.trim()) {
        const entry: HistoryEntry = {
          text: cur.text,
          regex: cur.regex,
          caseInsensitive: cur.caseInsensitive
        }
        searchHistory = [
          entry,
          ...searchHistory.filter(
            (h) =>
              !(h.text === entry.text && h.regex === entry.regex && h.caseInsensitive === entry.caseInsensitive)
          )
        ].slice(0, HISTORY_MAX)
        saveJSON(HISTORY_KEY, searchHistory)
      }
      set({
        searchHistory,
        search: {
          ...cur,
          matches: res.matches,
          truncated: res.truncated,
          cursor: 0,
          busy: false,
          // In full-view mode, jump to the first match.
          scrollTarget: !cur.filterMode && res.matches.length > 0 ? res.matches[0] : null,
          scrollNonce: cur.scrollNonce + 1,
          appliedNonce: cur.appliedNonce + 1
        }
      })
    } catch (err) {
      const cur = get().search
      set({
        search: {
          ...cur,
          busy: false,
          error: err instanceof Error ? err.message : String(err),
          matches: null,
          appliedNonce: cur.appliedNonce + 1
        }
      })
    }
  },

  clearSearch: () =>
    set((st) => ({ search: { ...emptySearch, appliedNonce: st.search.appliedNonce + 1 } })),

  stepMatch: (dir) => {
    const s = get().search
    if (!s.matches || s.matches.length === 0) return
    const n = s.matches.length
    const cursor = (s.cursor + dir + n) % n
    set({
      search: {
        ...s,
        cursor,
        scrollTarget: s.matches[cursor],
        scrollNonce: s.scrollNonce + 1
      }
    })
  },

  loadCategories: async () => {
    const { bundle, activeFile, categoryList, categoryListBusy } = get()
    if (!bundle || !activeFile || categoryList || categoryListBusy) return
    set({ categoryListBusy: true })
    try {
      const list = await window.api.getCategories(bundle.id, activeFile)
      // Guard against the file changing while we were loading.
      if (get().bundle?.id === bundle.id && get().activeFile === activeFile) {
        set({ categoryList: list })
      }
    } catch {
      set({ categoryList: [] })
    } finally {
      set({ categoryListBusy: false })
    }
  }
}))
