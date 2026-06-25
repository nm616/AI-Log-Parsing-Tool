import { useStore } from '../store'
import type { LogLevel } from '@shared/types'
import { CategoryFilter } from './CategoryFilter'
import { SearchHistory } from './SearchHistory'

const LEVELS: LogLevel[] = ['ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE', 'UNKNOWN']

export function SearchBar(): JSX.Element {
  const search = useStore((s) => s.search)
  const updateSearch = useStore((s) => s.updateSearch)
  const runSearch = useStore((s) => s.runSearch)
  const clearSearch = useStore((s) => s.clearSearch)
  const stepMatch = useStore((s) => s.stepMatch)
  const graphMode = useStore((s) => s.graphMode)
  const setGraphMode = useStore((s) => s.setGraphMode)
  const collapseDupes = useStore((s) => s.collapseDupes)
  const setCollapseDupes = useStore((s) => s.setCollapseDupes)
  const resultsPanel = useStore((s) => s.resultsPanel)
  const setResultsPanel = useStore((s) => s.setResultsPanel)

  const toggleLevel = (level: LogLevel): void => {
    const has = search.levels.includes(level)
    updateSearch({
      levels: has ? search.levels.filter((l) => l !== level) : [...search.levels, level]
    })
    // Apply immediately so level chips visibly filter without a separate click.
    void runSearch()
  }

  const matchCount = search.matches?.length ?? null

  return (
    <div className="searchbar">
      <div className="searchbar-row">
        <div className="view-toggle">
          <button className={graphMode ? '' : 'on'} onClick={() => setGraphMode(false)}>
            Log
          </button>
          <button className={graphMode ? 'on' : ''} onClick={() => setGraphMode(true)}>
            Graph
          </button>
        </div>
        <input
          className="search-text"
          type="text"
          placeholder="Search… (text or /regex/)"
          value={search.text}
          onChange={(e) => updateSearch({ text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void runSearch()
            if (e.key === 'Escape') clearSearch()
          }}
        />
        <SearchHistory />
        <label className="chk" title="Interpret search text as a regular expression">
          <input
            type="checkbox"
            checked={search.regex}
            onChange={(e) => updateSearch({ regex: e.target.checked })}
          />
          .*
        </label>
        <label className="chk" title="Case-insensitive">
          <input
            type="checkbox"
            checked={search.caseInsensitive}
            onChange={(e) => updateSearch({ caseInsensitive: e.target.checked })}
          />
          Aa
        </label>
        <button className="btn" onClick={() => void runSearch()} disabled={search.busy}>
          {search.busy ? '…' : 'Search'}
        </button>

        {matchCount !== null && (
          <span className="match-info">
            {matchCount === 0 ? (
              'no matches'
            ) : (
              <>
                {!search.filterMode && (
                  <>
                    {search.cursor + 1}/{matchCount}
                    <button className="navbtn" title="Previous match" onClick={() => stepMatch(-1)}>
                      ↑
                    </button>
                    <button className="navbtn" title="Next match" onClick={() => stepMatch(1)}>
                      ↓
                    </button>
                  </>
                )}
                {search.filterMode && `${matchCount.toLocaleString()} lines`}
                {search.truncated && ' (capped)'}
              </>
            )}
          </span>
        )}

        <label className="chk" title="Show only matching lines">
          <input
            type="checkbox"
            checked={search.filterMode}
            onChange={(e) => updateSearch({ filterMode: e.target.checked })}
          />
          Filter
        </label>
        <label className="chk" title="Collapse runs of identical consecutive lines">
          <input
            type="checkbox"
            checked={collapseDupes}
            onChange={(e) => setCollapseDupes(e.target.checked)}
          />
          Collapse dupes
        </label>
        <label className="chk" title="Show search results in a split pane (double-click to jump)">
          <input
            type="checkbox"
            checked={resultsPanel}
            onChange={(e) => setResultsPanel(e.target.checked)}
          />
          Results pane
        </label>
        <button className="btn ghost" onClick={clearSearch} title="Clear search">
          ✕
        </button>
      </div>

      <div className="searchbar-row levels">
        <CategoryFilter />
        <span className="lbl">levels:</span>
        {LEVELS.map((lvl) => (
          <label key={lvl} className={`level-chip level-${lvl}${search.levels.includes(lvl) ? ' on' : ''}`}>
            <input
              type="checkbox"
              checked={search.levels.includes(lvl)}
              onChange={() => toggleLevel(lvl)}
            />
            {lvl}
          </label>
        ))}
        <input
          className="search-process"
          type="text"
          placeholder="process…"
          value={search.process}
          onChange={(e) => updateSearch({ process: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void runSearch()
          }}
        />
        {search.error && <span className="search-error">{search.error}</span>}
      </div>
    </div>
  )
}
