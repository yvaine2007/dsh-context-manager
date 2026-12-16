# Context manager (dsh-上下文管理器)

## What it does

- Tool results larger than `replaceTriggerBytes` (default 4 KB) are split into line-aligned chunks, stored whole in a per-project SQLite database (`~/.dsh-context-manager/projects/<key>/store.db`, WAL mode; pre-rename installs fall back to `~/.dsh-context-saver`), and replaced in the model's view with the best-matching chunks plus retrieval pointers.
- Two tools become available: `ctx_search` (BM25-ranked chunk previews) and `ctx_resume` (full chunk by sequence number, explicit truncation only when capped).
- Small results, errors, and `ctx_*` calls pass through untouched. The session log stays lossless; the index is a derived cache.
- Auto-compaction is owned by this plugin: the ratio (20%–80%) is patched into every compaction engine (`agent/created`, `agent/status=idle`, `agent/pre-step` re-assertions), persisted to `~/.dsh/compact-control.json` (shared with dsh-compact-threshold, so both stay in sync), and exposed via `POST /api/context-manager/compact-state|compact-set|compact-now`.

## Data

One `store.db` per project key (hash of the session working directory). Tables: `journal` (one row per replaced call), `chunks` (full chunk text), `chunks_fts` (FTS5 external-content index).

## Limits

- BM25 uses the default unicode61 tokenizer: CJK matching is coarse (phrase runs, not word segmentation).
- Retrieval ranking is BM25 only in this version; recency fusion (RRF) and `ctx_stats` are planned.

## Composer widget

`client.js` registers a pill in `conversation.input.left`. It shows stored bytes, compaction ratio and used/window with a green/red trigger dot; clicking toggles an absolutely-positioned panel inside the slot container (`position:absolute` under the pill — no React portal; portal APIs are unavailable in some client builds, and `position:fixed` would be re-contained by the docked composer). The panel carries the model name, the auto-compaction slider with usage/window/trigger stats, a colored progress bar with a trigger marker, compact-now, per-project stats, the replace-threshold slider and the enable toggle. Changes go to `POST /api/context-manager/set`, mutate the live config, and persist to `overrides.json` under the plugin data dir; they do not touch the profile patch. A browser refresh is required once after installing this client entry.