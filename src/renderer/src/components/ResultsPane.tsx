import { useEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { ParsedFields } from '@shared/types'
import { useStore } from '../store'
import { convertLineTz } from '../tz'

const ROW_HEIGHT = 18

interface ResultsPaneProps {
  bundleId: string
  relPath: string
}

/** Notepad++-style "Find Results" list: matching lines; double-click to jump. */
export function ResultsPane({ bundleId, relPath }: ResultsPaneProps): JSX.Element {
  const matches = useStore((s) => s.search.matches)
  const truncated = useStore((s) => s.search.truncated)
  const jumpToLine = useStore((s) => s.jumpToLine)
  const timezone = useStore((s) => s.timezone)
  const selection = useStore((s) => s.selection)

  const cache = useRef<Map<number, { text: string; fields: ParsedFields }>>(new Map())
  const pending = useRef<Set<number>>(new Set())
  const [, setTick] = useState(0)
  const parentRef = useRef<HTMLDivElement>(null)

  // Reset the cache when the match set changes (a new search).
  useEffect(() => {
    cache.current = new Map()
    pending.current = new Set()
    setTick((t) => t + 1)
  }, [matches, bundleId, relPath])

  const count = matches?.length ?? 0
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20
  })
  const items = virtualizer.getVirtualItems()

  useEffect(() => {
    if (!matches || items.length === 0) return
    const need: number[] = []
    for (const vi of items) {
      const ln = matches[vi.index]
      if (ln === undefined) continue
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
  }, [matches, items, bundleId, relPath])

  if (!matches) return <div className="viewer-status">Run a search to see results here.</div>
  if (count === 0) return <div className="viewer-status">No matches.</div>

  const gutterWidth = `${String((matches[count - 1] ?? 0) + 1).length + 1}ch`

  return (
    <div className="results-pane">
      <div className="results-head">
        {count.toLocaleString()} result{count === 1 ? '' : 's'}
        {truncated ? ' (capped)' : ''} — double-click a line to jump
      </div>
      <div className="results-list" ref={parentRef}>
        <div style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative' }}>
          {items.map((vi) => {
            const ln = matches[vi.index]
            const row = cache.current.get(ln)
            const text = row ? convertLineTz(row.text, row.fields.timestamp, timezone) : ' '
            const level = row?.fields.level ?? 'UNKNOWN'
            const selected = selection && ln >= selection.startLine && ln <= selection.endLine
            return (
              <div
                key={vi.index}
                className={`row level-${level}${selected ? ' selected' : ''}`}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  minWidth: '100%',
                  width: 'max-content',
                  height: `${vi.size}px`,
                  transform: `translateY(${vi.start}px)`
                }}
                title="Double-click to jump to this line"
                onDoubleClick={() => jumpToLine(ln)}
              >
                <span className="gutter" style={{ width: gutterWidth }}>
                  {ln + 1}
                </span>
                <span className="content">{text}</span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
