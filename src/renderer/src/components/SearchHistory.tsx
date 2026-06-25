import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'

/** Dropdown of recent search queries; clicking one re-applies it (text + flags) and runs. */
export function SearchHistory(): JSX.Element {
  const history = useStore((s) => s.searchHistory)
  const applyHistory = useStore((s) => s.applyHistory)
  const clearHistory = useStore((s) => s.clearHistory)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  return (
    <div className="histdrop" ref={ref}>
      <button
        className="navbtn"
        title="Recent searches"
        onClick={() => setOpen((o) => !o)}
        disabled={history.length === 0}
      >
        ⟲
      </button>
      {open && history.length > 0 && (
        <div className="histdrop-panel">
          {history.map((h, i) => (
            <button
              key={i}
              className="histdrop-item"
              title={h.text}
              onClick={() => {
                setOpen(false)
                void applyHistory(h)
              }}
            >
              {h.regex && <span className="histdrop-flag">.*</span>}
              <span className="histdrop-text">{h.text}</span>
            </button>
          ))}
          <button className="histdrop-clear" onClick={() => clearHistory()}>
            Clear history
          </button>
        </div>
      )}
    </div>
  )
}
