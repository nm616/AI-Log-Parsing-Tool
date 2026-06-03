import type { DupRun } from '@shared/types'

/**
 * Maps between the collapsed *display* rows and the real *line* indices when
 * runs of duplicate lines are folded. Each collapsed run shows a single header
 * row in place of its `len` lines, hiding `len - 1` lines.
 *
 * `runs` are all foldable runs (sorted by start). `collapsed` is the subset of
 * run start-lines currently folded. Lines inside a collapsed run map to that
 * run's header row.
 */
export interface CollapseModel {
  /** Number of visible display rows. */
  displayCount: number
  /** Display row -> { line, headerLen } (headerLen set when the row is a folded header). */
  resolve: (displayIndex: number) => { line: number; headerLen: number | null }
  /** Real line -> display row (a line inside a collapsed run maps to its header). */
  displayForLine: (line: number) => number
}

export function buildCollapseModel(
  runs: DupRun[],
  collapsed: Set<number>,
  totalLines: number
): CollapseModel {
  // Active = only the runs currently collapsed, in order.
  const active = runs.filter((r) => collapsed.has(r.start))
  const starts: number[] = []
  const lens: number[] = []
  const displayStart: number[] = [] // display index of each header
  const hiddenBefore: number[] = [] // hidden lines before this run's start
  let hidden = 0
  for (const r of active) {
    hiddenBefore.push(hidden)
    starts.push(r.start)
    lens.push(r.len)
    displayStart.push(r.start - hidden)
    hidden += r.len - 1
  }
  const displayCount = Math.max(0, totalLines - hidden)

  const resolve = (d: number): { line: number; headerLen: number | null } => {
    if (active.length === 0) return { line: d, headerLen: null }
    // largest i with displayStart[i] <= d
    let lo = 0
    let hi = displayStart.length - 1
    let idx = -1
    while (lo <= hi) {
      const m = (lo + hi) >> 1
      if (displayStart[m] <= d) {
        idx = m
        lo = m + 1
      } else hi = m - 1
    }
    if (idx === -1) return { line: d, headerLen: null } // before the first run
    if (d === displayStart[idx]) return { line: starts[idx], headerLen: lens[idx] }
    const hiddenAfter = hiddenBefore[idx] + (lens[idx] - 1)
    return { line: d + hiddenAfter, headerLen: null }
  }

  const displayForLine = (line: number): number => {
    if (active.length === 0) return line
    // largest i with starts[i] <= line
    let lo = 0
    let hi = starts.length - 1
    let idx = -1
    while (lo <= hi) {
      const m = (lo + hi) >> 1
      if (starts[m] <= line) {
        idx = m
        lo = m + 1
      } else hi = m - 1
    }
    if (idx === -1) return line // before the first run (no hidden)
    if (line < starts[idx] + lens[idx]) return displayStart[idx] // inside this run -> header
    const hiddenAfter = hiddenBefore[idx] + (lens[idx] - 1)
    return line - hiddenAfter
  }

  return { displayCount, resolve, displayForLine }
}
