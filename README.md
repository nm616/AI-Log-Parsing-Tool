# AI Log Parser

A desktop app (Electron + TypeScript + React) for working with **AvaSure EPEE** diagnostic log bundles: open a `.zip`, browse the files, view/search/filter very large logs fast, graph events over time, and chat with Claude about what the logs mean.

## Features

- **Open log bundles** — point at an EPEE `.zip`; it extracts and shows all files in a tree.
- **Fast viewer** — virtualized rendering handles 100 MB+ logs smoothly, with level‑based coloring, horizontal scroll, inline edit, bookmarks, and a selectable timezone for timestamps.
- **Search & filter** — text/regex search with match navigation, plus filtering by level, process, and auto‑discovered **line categories** (signatures).
- **Graphs** — plot events over time (events scatter / line / area / bar) driven by the current filter, with drag‑ and wheel‑zoom down to the millisecond.
- **AI assistant** — chat with Claude about the logs. Claude reads on demand via tools (search/read/list/categories, optional web search), scoped to your selection, the filtered view, the whole file, or all loaded files. Auth via an Anthropic **API key** or your **Claude subscription** (local `claude` CLI). Responses render as Markdown.

## Develop

```bash
npm install        # install deps (pulls the Electron binary)
npm run dev        # launch with hot reload
npm run typecheck  # tsc (main/preload + renderer)
npm run lint
npm run test       # vitest (parsers, indexer, etc.)
npm run build      # bundle to out/
```

## Package & release (Windows)

```bash
npm run package    # build a local installer in release/
npm run publish    # build + upload to GitHub Releases (set GH_TOKEN first)
```

Packaging requires Windows **Developer Mode** on (or an elevated shell) due to electron‑builder's `winCodeSign` extraction. The app **auto‑updates** from GitHub Releases on launch.

See `CLAUDE.md` for architecture and conventions.

## Notes

- Sample log bundles (`Reference Logs/`) are **not** committed — they contain real device data (IPs, MACs, session IDs). Keep them local.
- Builds are currently **unsigned**; first install shows a Windows SmartScreen prompt ("More info → Run anyway").
