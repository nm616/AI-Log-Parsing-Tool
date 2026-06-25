# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm install        # install deps (pulls the Electron binary)
npm run dev        # launch the app with HMR (electron-vite dev)
npm run build      # typecheck + bundle main/preload/renderer into out/
npm run typecheck  # tsc --noEmit for both node (main/preload) and web (renderer) projects
npm run lint       # eslint over src
npm run format     # prettier --write
npm run test       # vitest run (unit tests for parsers/indexer)
npm test -- <name> # run a single vitest file/pattern
npm run package    # build + electron-builder --win (local Windows installer)
npm run publish    # build + upload installer + latest.yml to GitHub Releases (needs GH_TOKEN)
```

**Auto-update:** the app checks GitHub Releases on launch (`src/main/updater.ts`, `electron-updater`) and prompts to restart when a newer release is downloaded (packaged builds only). Configure the repo in `electron-builder.yml` (`publish:` owner/repo). To ship an update: bump `version`, then `GH_TOKEN=<token> npm run publish`. Auto-update from GitHub needs a **public** releases repo (a private repo would require embedding a token in the client).

`npm run package` requires Windows **Developer Mode** on (or an elevated/admin shell) — electron-builder's `winCodeSign` archive contains symlinks that Windows won't extract otherwise. For day-to-day dev/testing use `npm run dev` (or `npm run build` + `npm start`); the installer step is only for distribution.

## Project layout

`electron-vite` three-process structure:
- `src/main/` — Node process: app lifecycle (`index.ts`), IPC handlers (`ipc.ts`).
  - `services/bundle.ts` — opens/extracts `.zip` bundles to temp, enumerates files, resolves relPath→abspath. Pretty-prints `.json` snapshots in place after extraction (invalid/mislabeled JSON is left as raw text); everything downstream is line-based and uses the formatted copy.
  - `services/indexer.ts` + `workers/indexer.worker.ts` — worker-thread line-offset indexing; `getLines`/`readLines` do random-access range reads (the 100 MB path). `scanFile` streams for search; `getLinesAt` reads scattered lines for filtered views.
  - `services/settings.ts` — encrypted (`safeStorage`) API-key + model storage + auth `provider` (`'apiKey' | 'subscription'`); key never leaves main.
  - `services/claude.ts` — `startAnalysis()` (one-shot explain/trace) and `startChat()` (**agentic, tool-using**). Chat is scoped (`selection`/`filtered`/`file`/`bundle`): the API-key provider runs a tool loop (`search_logs`/`read_lines`/`list_files`/`get_categories`/`semantic_search` stub + optional server `web_search`); the subscription provider runs the `claude` CLI in the bundle extract dir with `Read`/`Grep`/`Glob`(+`WebSearch`) so it inspects files natively. Tool backends live in `ipc.ts` (`searchLogsFor`, `computeCategories`, `ensureIndexedQuiet`, `listFiles`, `bundleDir`). `services/filter.ts#buildMatcher` is shared by search, graph, and chat tools.
  - `services/subscription.ts` — subscription auth: spawns the local `claude` CLI (`claude.exe` on Windows) in `-p --output-format stream-json` mode (tools off, MCP skipped, neutral cwd, `ANTHROPIC_API_KEY` stripped) and forwards `content_block_delta` text. **No OAuth is implemented** — direct subscription OAuth in third-party apps is ToS-prohibited/blocked; we invoke the user's logged-in CLI instead (`claude /login`).
  - `parsers/` — `detectKind`, `makeParserContext`, `createLineParser` (one stateful parser per file, fed lines in order), and `categorize(fields)` which derives a stable line "signature" (variable data stripped) for the category filter + graphs. Tests in `parsers/__tests__/`.
  - Category discovery: `file:getCategories` streams a file, tallies `categorize()` per line (cached per file); `SearchRequest.categories` filters the view to selected signatures. Renderer: `components/CategoryFilter.tsx` (multi-select dropdown).
  - Graphing: `file:getTimeSeries` applies the **same filter as the log** (shared `services/filter.ts#buildMatcher`, used by search too) and caches the matched timed events per criteria; `services/timeseries.ts` buckets them (auto/chosen interval, optional zoom window) into count series — **dense** (every bucket) for small spans, **sparse** (only non-empty buckets + zero flanks) for large spans, so a fine width like 1s/1ms is honored globally instead of being silently coarsened. Renderer: `components/GraphPanel.tsx` (recharts, **real numeric time axis** via `tz.ts`, line/area/bar, **mouse-wheel zoom toward the cursor + drag-to-select zoom** that re-window/re-bucket finer, Reset zoom; tooltips show only non-zero series). Series = one per selected category, else a single combined series. The **default "Events" mode** (`file:getEvents`, scatter) plots each matching event individually at its exact timestamp with one category per Y row — so distinct events never get bucketed together (line/area/bar remain for rate/overview). The graph re-fetches on `search.appliedNonce` so it tracks whatever filter is applied to the view. Timestamps are second-resolution from the syslog header; the journal parser uses an embedded ISO timestamp (e.g. GStreamer `[...HH:MM:SS.mmm...]`) for millisecond precision where present. Untimed lines (kernel uptime, continuations) are excluded and reported.
- `src/preload/` — `contextBridge` exposing the typed `window.api` (`index.ts`); renderer global typing in `index.d.ts`.
- `src/renderer/` — React UI. `App.tsx` (3-pane layout; the viewer area splits into the log view + a Notepad++-style `ResultsPane` of matches, double-click a result → `store.jumpToLine` scrolls/selects it in the main view), `store.ts` (zustand; holds bundle/selection/search state, persisted **filter history**, results-pane prefs), `components/` (`FileTree`, `SearchBar`, `LogViewer` with `@tanstack/react-virtual` — full + filtered + **collapse-duplicates** modes (folds runs of identical consecutive lines via `collapse.ts`'s display↔line mapping, gutter ▸/▾ arrows + ×N badge; `file:getDuplicateRuns` finds the runs) with match highlight/scroll, `GraphPanel`, `CategoryFilter`, `AIPanel` — agentic chat with scope/web controls; assistant messages render Markdown via `react-markdown` + `remark-gfm`).
- `src/shared/types.ts` — **the IPC contract** (`Api` interface + `Channels` map). Single source of truth; preload and main are both typed against it. Add a channel here first, then both sides.

Path aliases: `@shared/*` (all processes), `@renderer/*` (renderer). Build output goes to `out/`. Note: under `"type": "module"` the preload emits as `index.mjs` — `main/index.ts` references it by that extension.

## Architecture

**Stack: Electron + TypeScript.** Architectural constraints to respect:
- Logs are large: individual `app.log` / `epee-service.log` files reach **50–100+ MB**. Parse in the **main (Node) process** with streaming reads (`fs.createReadStream` + line splitting), never `readFileSync`. Render with a **virtualized** view (e.g. Monaco/CodeMirror or a windowed list) — never inject a 100 MB string into the DOM. Move heavy parsing off the UI thread (worker threads / a worker process) and stream results to the renderer over IPC.
- The renderer hosts the Notepad++-class editor and charting; keep parsing, file I/O, zip extraction, and Claude calls in the main process behind a typed IPC boundary.
- AI assistance integrates the **Anthropic Claude API / Agent SDK** (`@anthropic-ai/sdk` or the TS Agent SDK) from the main process — never expose the API key to the renderer.

## Product goals

The tool is an AI-assisted log parser/viewer. Planned features:
1. **Notepad++-equivalent text editing** — open/edit large files, find/replace (incl. regex), syntax/keyword highlighting, multi-file tabs, bookmarks, line ops.
2. **Structured log analysis** — parse semi-structured log lines into fields (timestamp, host, process, PID, level, logger/tag, message) and let users **sort, filter, view, and graph** events by those fields (e.g. error rate over time, events per process).
3. **AI interpretation** — use Claude to explain what a log line/sequence means and to reconstruct/trace the chain of events behind a specific issue (stack-trace–style analysis).
4. **Troubleshooting** — surface anomalies and guide the user toward root cause across the multiple files in a log bundle.

## Log domain (what the parser must handle)

`Reference Logs/` contains real **AvaSure EPEE device** diagnostic bundles, named like `<host>-<id>-<date>-<time>.zip`. Each zip extracts to a single `epeeservicelogs/` directory containing **25 files** of mixed formats. The parser is expected to ingest the whole bundle, not just one file.

**Three distinct line formats coexist and must each be detected:**

1. **systemd journal export (syslog-style)** — `app.log`, `epee-service.log`, `utilitydaemon.log`, `selftest.log`, `gstreamer-service.log`. Each file starts with a `-- Journal begins at ... --` banner line (skip it). Lines look like:
   ```
   Jun 01 20:51:09 CASJMMVHX001-NAC java[1010]: INFO/EpeeService:main EpeeService Starting!
   ```
   Fields: `<MMM DD HH:MM:SS> <hostname> <process>[<pid>]: <message>`. **Note the timestamp has no year** — derive it from the bundle name/journal banner. The message portion is itself inconsistent and needs sub-parsing:
   - App style: `LEVEL/Logger:method message` (e.g. `INFO/EpeeService:main ...`, `DEBUG/IOManager: ...`).
   - Python daemons: `[LEVEL] component: function: message`.
   - C++/native: `Class_Cpp:line: Info: ...` or `[2026-06-01 20:51:26.720 - 2407 - info - File.cc:48] ...`.
   - Embedded Java logging framework dumps (`java.util.logging` style, `WARNING:` continuation lines) and SLF4J noise also appear. Multi-line entries (stack traces, JSON payloads) follow a header line and must be coalesced.

2. **Kernel ring buffer** — `kernel.log`. Format `[   seconds.micros] message` (monotonic uptime, not wall-clock):
   ```
   [    0.000000] Booting Linux on physical CPU 0x0
   ```

3. **Structured JSON / plain text snapshots** — point-in-time state, not time-series logs:
   - JSON: `active-streams.json`, `pair-history.json`, `database-info.json`, `epeeSettings.json`, `gstreamer-service.json`. (`active-streams.json` may be `[]`/`{}` when idle; can contain nested RTP track stats with error counters.)
   - Text: `self-test-results.txt` (human-formatted ASCII-art report with `[PASSED]`/`[FAILED]` fields), plus networking snapshots (`ifconfig.txt`, `ip-route.txt`, `arp.txt`, `sockets.txt`, `ps.txt`, `threads.txt`, etc.).

When building parsing/graphing logic, validate against all three sample bundles in `Reference Logs/` — they vary widely in size (one bundle's `app.log` is ~100 MB, another's ~0.3 MB) and in whether optional files are populated or empty, which exercises both the streaming and empty-state paths.
