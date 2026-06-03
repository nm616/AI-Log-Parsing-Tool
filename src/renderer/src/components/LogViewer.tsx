import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { DupRun, FileMeta, IndexProgress, ParsedFields } from '@shared/types'
import { useStore, fileKey } from '../store'
import { convertLineTz } from '../tz'
import { buildCollapseModel } from '../collapse'

const CHUNK = 1000 // lines fetched per request in full-file mode
const ROW_HEIGHT = 18

interface RowData {
  text: string
  fields: ParsedFields
}

interface LogViewerProps {
  bundleId: string
  relPath: string
}

export function LogViewer({ bundleId, relPath }: LogViewerProps): JSX.Element {
  const [meta, setMeta] = useState<FileMeta | null>(null)
  const [progress, setProgress] = useState<IndexProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [, setTick] = useState(0)

  const setSelection = useStore((s) => s.setSelection)
  const selection = useStore((s) => s.selection)
  const search = useStore((s) => s.search)
  const bookmarksByFile = useStore((s) => s.bookmarks)
  const editsByFile = useStore((s) => s.edits)
  const toggleBookmark = useStore((s) => s.toggleBookmark)
  const setLineEdit = useStore((s) => s.setLineEdit)
  const timezone = useStore((s) => s.timezone)
  const collapseDupes = useStore((s) => s.collapseDupes)

  const fk = fileKey(bundleId, relPath)
  const bookmarkSet = useMemo(() => new Set(bookmarksByFile[fk] ?? []), [bookmarksByFile, fk])
  const fileEdits = editsByFile[fk] ?? {}

  const [editingLine, setEditingLine] = useState<number | null>(null)
  const [editValue, setEditValue] = useState('')

  // Duplicate-run folding state.
  const [dupRuns, setDupRuns] = useState<DupRun[] | null>(null)
  const [collapsedSet, setCollapsedSet] = useState<Set<number>>(new Set())

  const filtered = search.filterMode && search.matches !== null
  const matches = search.matches

  const cache = useRef<Map<number, RowData>>(new Map())
  const loadedChunks = useRef<Set<number>>(new Set())
  const pending = useRef<Set<number>>(new Set())
  const parentRef = useRef<HTMLDivElement>(null)
  const anchor = useRef<number | null>(null)

  const matchSet = useMemo(
    () => (!filtered && matches ? new Set(matches) : null),
    [filtered, matches]
  )

  // Reset everything when the file changes.
  useEffect(() => {
    let cancelled = false
    cache.current = new Map()
    loadedChunks.current = new Set()
    pending.current = new Set()
    setMeta(null)
    setError(null)
    setProgress(null)
    setDupRuns(null)
    setCollapsedSet(new Set())

    const off = window.api.onIndexProgress((p) => {
      if (!cancelled && p.relPath === relPath && p.bundleId === bundleId) setProgress(p)
    })

    window.api
      .getFileMeta(bundleId, relPath)
      .then((m) => {
        if (!cancelled) setMeta(m)
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      })

    return () => {
      cancelled = true
      off()
    }
  }, [bundleId, relPath])

  // Load duplicate runs when collapsing is enabled (default: all folded).
  useEffect(() => {
    if (!collapseDupes || dupRuns !== null) return
    let cancelled = false
    window.api
      .getDuplicateRuns(bundleId, relPath)
      .then((runs) => {
        if (cancelled) return
        setDupRuns(runs)
        setCollapsedSet(new Set(runs.map((r) => r.start)))
      })
      .catch(() => {
        if (!cancelled) setDupRuns([])
      })
    return () => {
      cancelled = true
    }
  }, [collapseDupes, dupRuns, bundleId, relPath])

  const foldStartSet = useMemo(() => new Set((dupRuns ?? []).map((r) => r.start)), [dupRuns])
  const model = useMemo(
    () => buildCollapseModel(dupRuns ?? [], collapsedSet, meta?.totalLines ?? 0),
    [dupRuns, collapsedSet, meta]
  )

  const collapseActive = collapseDupes && !filtered && (dupRuns?.length ?? 0) > 0

  const rowCount = collapseActive
    ? model.displayCount
    : filtered
      ? (matches?.length ?? 0)
      : (meta?.totalLines ?? 0)

  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 30
  })
  const virtualItems = virtualizer.getVirtualItems()

  // Underlying line for a display row (mode-aware).
  const lineAt = useCallback(
    (rowIndex: number): number =>
      collapseActive
        ? model.resolve(rowIndex).line
        : filtered && matches
          ? matches[rowIndex]
          : rowIndex,
    [collapseActive, model, filtered, matches]
  )

  // Load the data needed to cover the visible range.
  useEffect(() => {
    if (!meta || virtualItems.length === 0) return

    // Scattered modes (filtered or collapsed) batch arbitrary line indices.
    if (filtered || collapseActive) {
      const need: number[] = []
      for (const vi of virtualItems) {
        const ln = lineAt(vi.index)
        if (ln === undefined || ln < 0) continue
        if (!cache.current.has(ln) && !pending.current.has(ln)) {
          need.push(ln)
          pending.current.add(ln)
        }
      }
      if (need.length === 0) return
      window.api
        .getLinesAt({ bundleId, relPath, indices: need })
        .then((res) => {
          need.forEach((ln, i) => {
            cache.current.set(ln, { text: res.lines[i], fields: res.parsed[i] })
            pending.current.delete(ln)
          })
          setTick((t) => t + 1)
        })
        .catch(() => need.forEach((ln) => pending.current.delete(ln)))
      return
    }

    // Full-file mode: fetch by contiguous chunk.
    const first = virtualItems[0].index
    const last = virtualItems[virtualItems.length - 1].index
    for (let c = Math.floor(first / CHUNK); c <= Math.floor(last / CHUNK); c++) {
      if (loadedChunks.current.has(c) || pending.current.has(c)) continue
      pending.current.add(c)
      const start = c * CHUNK
      window.api
        .getLines({ bundleId, relPath, start, count: CHUNK })
        .then((res) => {
          for (let i = 0; i < res.lines.length; i++) {
            cache.current.set(res.start + i, { text: res.lines[i], fields: res.parsed[i] })
          }
          loadedChunks.current.add(c)
          pending.current.delete(c)
          setTick((t) => t + 1)
        })
        .catch(() => pending.current.delete(c))
    }
  }, [meta, virtualItems, bundleId, relPath, filtered, collapseActive, lineAt])

  // Scroll to the current match when navigation fires.
  useEffect(() => {
    if (search.scrollTarget === null) return
    if (collapseActive) {
      virtualizer.scrollToIndex(model.displayForLine(search.scrollTarget), { align: 'center' })
    } else if (filtered && matches) {
      const pos = matches.indexOf(search.scrollTarget)
      if (pos >= 0) virtualizer.scrollToIndex(pos, { align: 'center' })
    } else {
      virtualizer.scrollToIndex(search.scrollTarget, { align: 'center' })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.scrollNonce])

  const onRowClick = useCallback(
    (lineIndex: number, shiftKey: boolean) => {
      if (shiftKey && anchor.current !== null) {
        setSelection({
          startLine: Math.min(anchor.current, lineIndex),
          endLine: Math.max(anchor.current, lineIndex)
        })
      } else {
        anchor.current = lineIndex
        setSelection({ startLine: lineIndex, endLine: lineIndex })
      }
    },
    [setSelection]
  )

  const toggleCollapse = useCallback((start: number) => {
    setCollapsedSet((prev) => {
      const next = new Set(prev)
      if (next.has(start)) next.delete(start)
      else next.add(start)
      return next
    })
  }, [])

  const beginEdit = useCallback((lineIndex: number, currentText: string) => {
    setEditingLine(lineIndex)
    setEditValue(currentText)
  }, [])

  const commitEdit = useCallback(() => {
    if (editingLine === null) return
    setLineEdit(fk, editingLine, editValue)
    setEditingLine(null)
  }, [editingLine, editValue, fk, setLineEdit])

  if (error) return <div className="viewer-status error">Failed to open: {error}</div>

  if (!meta) {
    const pct =
      progress && progress.size > 0
        ? Math.round((progress.bytesRead / progress.size) * 100)
        : null
    return (
      <div className="viewer-status">
        Indexing {relPath}…
        {progress && (
          <span className="progress">
            {' '}
            {progress.linesIndexed.toLocaleString()} lines{pct !== null ? ` (${pct}%)` : ''}
          </span>
        )}
      </div>
    )
  }

  if (meta.totalLines === 0) return <div className="viewer-status">{relPath} is empty.</div>
  if (filtered && rowCount === 0)
    return <div className="viewer-status">No lines match the current filter.</div>

  const digits = String(meta.totalLines).length
  const gutterWidth = `${digits + (collapseActive ? 3 : 1)}ch`
  const currentMatchLine =
    !filtered && matches && matches.length > 0 ? matches[search.cursor] : -1

  return (
    <div className="viewer" ref={parentRef}>
      <div
        className="viewer-inner"
        style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative' }}
      >
        {virtualItems.map((vi) => {
          const res = collapseActive
            ? model.resolve(vi.index)
            : { line: lineAt(vi.index), headerLen: null as number | null }
          const ln = res.line
          const headerLen = res.headerLen
          const isExpandedStart = collapseActive && headerLen === null && foldStartSet.has(ln)
          const foldable = collapseActive && (headerLen !== null || isExpandedStart)

          const row = cache.current.get(ln)
          const edited = Object.prototype.hasOwnProperty.call(fileEdits, ln)
          const rawText = edited ? fileEdits[ln] : row?.text
          const text =
            !edited && row ? convertLineTz(row.text, row.fields.timestamp, timezone) : rawText
          const level = row?.fields.level ?? 'UNKNOWN'
          const selected =
            selection && ln >= selection.startLine && ln <= selection.endLine
          const isMatch = matchSet?.has(ln)
          const isCurrent = ln === currentMatchLine
          const bookmarked = bookmarkSet.has(ln)
          const isEditing = editingLine === ln
          return (
            <div
              key={vi.index}
              className={[
                'row',
                `level-${level}`,
                selected ? 'selected' : '',
                row?.fields.isContinuation ? 'continuation' : '',
                isMatch ? 'match' : '',
                isCurrent ? 'current-match' : '',
                bookmarked ? 'bookmarked' : '',
                edited ? 'edited' : '',
                headerLen !== null ? 'dup-header' : ''
              ]
                .filter(Boolean)
                .join(' ')}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                minWidth: '100%',
                width: 'max-content',
                height: `${vi.size}px`,
                transform: `translateY(${vi.start}px)`
              }}
              onClick={(e) => !isEditing && onRowClick(ln, e.shiftKey)}
              onDoubleClick={() => beginEdit(ln, rawText ?? '')}
            >
              <span
                className="gutter"
                style={{ width: gutterWidth }}
                title={bookmarked ? 'Remove bookmark' : 'Bookmark this line'}
                onClick={(e) => {
                  e.stopPropagation()
                  toggleBookmark(fk, ln)
                }}
              >
                {collapseActive &&
                  (foldable ? (
                    <span
                      className="fold-arrow"
                      title={headerLen !== null ? 'Expand duplicates' : 'Collapse duplicates'}
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleCollapse(ln)
                      }}
                    >
                      {headerLen !== null ? '▸' : '▾'}
                    </span>
                  ) : (
                    <span className="fold-arrow spacer" />
                  ))}
                <span className="bookmark-dot">{bookmarked ? '●' : ''}</span>
                {ln + 1}
              </span>
              {isEditing ? (
                <input
                  className="edit-input"
                  value={editValue}
                  autoFocus
                  onChange={(e) => setEditValue(e.target.value)}
                  onBlur={commitEdit}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      commitEdit()
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      setEditingLine(null)
                    }
                  }}
                />
              ) : (
                <span className="content">
                  {text !== undefined ? text : ' '}
                  {headerLen !== null && <span className="dup-badge">×{headerLen}</span>}
                </span>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
