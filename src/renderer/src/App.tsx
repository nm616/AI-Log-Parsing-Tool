import { useCallback, useEffect, useRef, useState } from 'react'
import { FileTree } from './components/FileTree'
import { LogViewer } from './components/LogViewer'
import { GraphPanel } from './components/GraphPanel'
import { ResultsPane } from './components/ResultsPane'
import { SearchBar } from './components/SearchBar'
import AIPanel from './components/AIPanel'
import { useStore } from './store'
import { TIMEZONES } from './tz'

const DOCK_KEY = 'ai-log-parser.dock'
const DOCK_MIN = 120
const DOCK_DEFAULT = 280

interface DockPrefs {
  height: number
  collapsed: boolean
}

function loadDock(): DockPrefs {
  try {
    const raw = localStorage.getItem(DOCK_KEY)
    if (raw) return JSON.parse(raw) as DockPrefs
  } catch {
    /* ignore */
  }
  return { height: DOCK_DEFAULT, collapsed: false }
}

// Easter egg: click "TZ" 7 times within 3 seconds.
const DINO = String.raw`
   AMAZING!

               __
              / _)
     _.----._/ /
    /         /
 __/ (  | (  |
/__.-'|_|--|_|
`

function App(): JSX.Element {
  const bundle = useStore((s) => s.bundle)
  const activeFile = useStore((s) => s.activeFile)
  const selection = useStore((s) => s.selection)
  const opening = useStore((s) => s.opening)
  const error = useStore((s) => s.error)
  const recents = useStore((s) => s.recents)
  const openBundle = useStore((s) => s.openBundle)
  const openRecent = useStore((s) => s.openRecent)
  const dismissError = useStore((s) => s.dismissError)
  const graphMode = useStore((s) => s.graphMode)
  const resultsPanel = useStore((s) => s.resultsPanel)
  const resultsHeight = useStore((s) => s.resultsHeight)
  const setResultsHeight = useStore((s) => s.setResultsHeight)
  const hasMatches = useStore((s) => (s.search.matches?.length ?? 0) > 0)
  const treeWidth = useStore((s) => s.treeWidth)
  const setTreeWidth = useStore((s) => s.setTreeWidth)
  const timezone = useStore((s) => s.timezone)
  const setTimezone = useStore((s) => s.setTimezone)

  const [dock, setDock] = useState<DockPrefs>(loadDock)
  const dragging = useRef(false)
  const splitRef = useRef<HTMLDivElement>(null)

  // Drag the divider between the log viewer and the results pane.
  const startResultsResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      const onMove = (ev: MouseEvent): void => {
        const rect = splitRef.current?.getBoundingClientRect()
        if (rect) setResultsHeight(rect.bottom - ev.clientY)
      }
      const onUp = (): void => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        document.body.style.cursor = ''
      }
      document.body.style.cursor = 'row-resize'
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [setResultsHeight]
  )

  // Easter egg state.
  const [egg, setEgg] = useState(false)
  const eggClicks = useRef<number[]>([])
  const bumpEgg = (e: React.MouseEvent): void => {
    e.preventDefault() // don't open the timezone select when tapping the "TZ" text
    const now = Date.now()
    eggClicks.current = [...eggClicks.current, now].filter((t) => now - t <= 3000)
    if (eggClicks.current.length >= 7) {
      eggClicks.current = []
      setEgg(true)
    }
  }
  useEffect(() => {
    if (!egg) return
    const id = setTimeout(() => setEgg(false), 4000)
    return () => clearTimeout(id)
  }, [egg])

  // Drag the divider between the file tree and the editor region.
  const startSidebarResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      const onMove = (ev: MouseEvent): void => setTreeWidth(ev.clientX)
      const onUp = (): void => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        document.body.style.cursor = ''
      }
      document.body.style.cursor = 'col-resize'
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [setTreeWidth]
  )

  useEffect(() => {
    try {
      localStorage.setItem(DOCK_KEY, JSON.stringify(dock))
    } catch {
      /* ignore */
    }
  }, [dock])

  // Drag the dock's top edge to resize, VSCode-style.
  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    dragging.current = true
    const onMove = (ev: MouseEvent): void => {
      if (!dragging.current) return
      const max = window.innerHeight - 220
      const next = Math.min(max, Math.max(DOCK_MIN, window.innerHeight - ev.clientY - 24))
      setDock((d) => ({ ...d, height: next, collapsed: false }))
    }
    const onUp = (): void => {
      dragging.current = false
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
    }
    document.body.style.cursor = 'row-resize'
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [])

  const toggleCollapse = (): void => setDock((d) => ({ ...d, collapsed: !d.collapsed }))

  return (
    <div className="app-shell">
      <header className="app-header">
        <h1>AI Log Parser</h1>
        <button className="open-btn" onClick={() => void openBundle()} disabled={opening}>
          {opening ? 'Opening…' : 'Open bundle…'}
        </button>
        <label className="tz-picker" title="Display log timestamps in this timezone (files are UTC)">
          <span onClick={bumpEgg}>TZ</span>
          <select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            {TIMEZONES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
      </header>

      <div className="app-body">
        <aside className="pane pane-tree" style={{ width: `${treeWidth}px` }}>
          <FileTree />
        </aside>
        <div
          className="col-resize"
          onMouseDown={startSidebarResize}
          role="separator"
          aria-orientation="vertical"
        />

        <div className="editor-region">
          <main className="pane pane-viewer">
            {bundle && activeFile ? (
              <>
                <SearchBar />
                {graphMode ? (
                  <GraphPanel />
                ) : (
                  <div className="viewer-split" ref={splitRef}>
                    <div className="viewer-top">
                      <LogViewer
                        key={`${bundle.id}:${activeFile}`}
                        bundleId={bundle.id}
                        relPath={activeFile}
                      />
                    </div>
                    {resultsPanel && hasMatches && (
                      <>
                        <div
                          className="split-resize"
                          onMouseDown={startResultsResize}
                          role="separator"
                          aria-orientation="horizontal"
                        />
                        <div className="results-dock" style={{ height: `${resultsHeight}px` }}>
                          <ResultsPane bundleId={bundle.id} relPath={activeFile} />
                        </div>
                      </>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="welcome">
                <p>Open a log bundle (.zip) to begin.</p>
                {recents.length > 0 && (
                  <div className="recents">
                    <div className="recents-label">Recent</div>
                    <ul>
                      {recents.map((r) => (
                        <li key={r.path} title={r.path} onClick={() => void openRecent(r.path)}>
                          {r.name}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </main>

          <section
            className="ai-dock"
            style={{ height: dock.collapsed ? undefined : `${dock.height}px` }}
          >
            {!dock.collapsed && (
              <div
                className="ai-dock-resize"
                onMouseDown={startResize}
                role="separator"
                aria-orientation="horizontal"
              />
            )}
            <header className="ai-dock-header" onDoubleClick={toggleCollapse}>
              <span className="ai-dock-title">AI Assistant</span>
              <button
                className="ai-dock-toggle"
                onClick={toggleCollapse}
                title={dock.collapsed ? 'Expand panel' : 'Collapse panel'}
                aria-label={dock.collapsed ? 'Expand panel' : 'Collapse panel'}
              >
                {dock.collapsed ? '▴' : '▾'}
              </button>
            </header>
            {!dock.collapsed && (
              <div className="ai-dock-body">
                <AIPanel
                  bundleId={bundle?.id ?? null}
                  relPath={activeFile}
                  selection={selection}
                />
              </div>
            )}
          </section>
        </div>
      </div>

      <footer className="app-footer">
        {activeFile ? (
          <span>
            {activeFile}
            {selection
              ? selection.startLine === selection.endLine
                ? ` · line ${selection.startLine + 1}`
                : ` · lines ${selection.startLine + 1}–${selection.endLine + 1}`
              : ' · click a line to select; shift-click to extend'}
          </span>
        ) : (
          <span>No file open</span>
        )}
      </footer>

      {error && (
        <div className="toast" role="alert" onClick={dismissError}>
          <span>{error}</span>
          <button className="toast-close" aria-label="Dismiss">
            ✕
          </button>
        </div>
      )}

      {egg && (
        <div className="egg-overlay" onClick={() => setEgg(false)}>
          <pre className="egg-dino">{DINO}</pre>
        </div>
      )}
    </div>
  )
}

export default App
