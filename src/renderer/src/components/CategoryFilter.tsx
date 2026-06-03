import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'

/**
 * Multi-select dropdown of the distinct line categories (signatures) discovered
 * in the active file. Selecting categories restricts the view/search to them and
 * feeds the (upcoming) graphs. Categories are discovered lazily on first open.
 */
export function CategoryFilter(): JSX.Element {
  const categoryList = useStore((s) => s.categoryList)
  const busy = useStore((s) => s.categoryListBusy)
  const loadCategories = useStore((s) => s.loadCategories)
  const selected = useStore((s) => s.search.categories)
  const updateSearch = useStore((s) => s.updateSearch)
  const runSearch = useStore((s) => s.runSearch)

  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)

  // Close on outside click.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const openDropdown = (): void => {
    setOpen((o) => !o)
    if (!categoryList) void loadCategories()
  }

  const selectedSet = useMemo(() => new Set(selected), [selected])

  const visible = useMemo(() => {
    const list = categoryList ?? []
    const q = filter.trim().toLowerCase()
    const filtered = q ? list.filter((c) => c.key.toLowerCase().includes(q)) : list
    return filtered.slice(0, 500)
  }, [categoryList, filter])

  const toggle = (key: string): void => {
    const next = selectedSet.has(key) ? selected.filter((k) => k !== key) : [...selected, key]
    updateSearch({ categories: next })
    void runSearch()
  }

  const clearAll = (): void => {
    updateSearch({ categories: [] })
    void runSearch()
  }

  return (
    <div className="catfilter" ref={rootRef}>
      <button className="catfilter-btn" onClick={openDropdown} title="Filter by log line category">
        Categories{selected.length > 0 ? ` (${selected.length})` : ''} ▾
      </button>
      {open && (
        <div className="catfilter-panel">
          <div className="catfilter-head">
            <input
              className="catfilter-search"
              type="text"
              placeholder="Filter categories…"
              value={filter}
              autoFocus
              onChange={(e) => setFilter(e.target.value)}
            />
            {selected.length > 0 && (
              <button className="catfilter-clear" onClick={clearAll}>
                Clear ({selected.length})
              </button>
            )}
          </div>
          <div className="catfilter-list">
            {busy && <div className="catfilter-status">Scanning file…</div>}
            {!busy && categoryList && visible.length === 0 && (
              <div className="catfilter-status">No matching categories.</div>
            )}
            {visible.map((c) => (
              <label key={c.key} className="catfilter-item" title={c.key}>
                <input
                  type="checkbox"
                  checked={selectedSet.has(c.key)}
                  onChange={() => toggle(c.key)}
                />
                <span className="catfilter-key">{c.key}</span>
                <span className="catfilter-count">{c.count.toLocaleString()}</span>
              </label>
            ))}
            {categoryList && categoryList.length > 500 && !filter && (
              <div className="catfilter-status">
                Showing top 500 of {categoryList.length.toLocaleString()} — type to find more.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
