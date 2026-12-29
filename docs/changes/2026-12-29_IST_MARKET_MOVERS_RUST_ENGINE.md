# Market Movers Rust Engine, Instant-Filter Store, and Phase 3 Trader Features — 29 December 2026 IST

- **Branch / worktree:** `market_movers_rust_engine` (`C:\Users\dharm\.gemini\antigravity\worktrees\EOD Charting Platform\market_movers_rust_engine`, branched from `main @ 0650c5c8`). Uncommitted.
- **Scope:** Replaced the legacy Market Movers pipeline (`daily_market_snapshot` N+1 SQLite → full OHLCV JSON IPC → JS Web Worker) with a market-agnostic, data-only Rust summary engine, a disposable sidecar cache, a React/Zustand instant-filter store, Phase 1 Sidebar/FullView UI bug fixes, and Phase 3 trader features. Legacy `daily_market_snapshot.rs` and its Tauri commands remain intact for backwards compatibility.

## What Was Built

### 1. Rust Market Movers Engine (`src-tauri-shell/src/database/market_movers.rs`)
- Zero new Cargo dependencies (`std::thread::scope` + `AtomicUsize` chunked queue, chunk size `32`, worker cap `2..=8`).
- Single read-only SQLite connection bulk preload (Q1 active instruments up to `50_000`, Q2 `instrument_identity_history`, Q3 `corporate_actions` strictly for adjusted fallback calculation — zero CA warnings or `ChartEventRecord`s, Q4 `read_time_mapping::load_all`, Q5 `adjusted_eod` sync state + raw SQLite stats, Q6 optional `intraday/daily_built` metadata and intraday-only symbols).
- Zero hardcoded exchange/series rules (all exchanges including `_INDEX`, `NASDAQ`, `CRYPTO` scanned with `series` and `isIndex` tags).
- In-memory canonical target resolution (`same_chart_settlement`, predecessor rename chain cycle/depth-32/date-order checks, `InMemorySymbolMetadata`).
- Upfront modal-date estimation and stale-date pruning using `eod_binary_state` / `eod_prices` bulk last dates before opening `.eod` files.
- Tail-bounded 29-bar reads (`21 + SCAN_PADDING_BARS = 8`) with read priority: `daily_source` built-daily (excluding `unfinished_date`) → fresh canonical `eod_adjusted/` fast path (`CANONICAL_INCLUDE_DIVIDENDS = false`, `CANONICAL_INCLUDE_RIGHTS = true`, fail-closed) → raw `.eod` + serial `Hybrid` SQLite fallback after scope join, always running `recompute_prev_close` + `guard_previous_close`.
- Progress emitted on `"market-movers:progress"` every `100` symbols and on completion/cancellation; registered `get_market_movers_summary`, `cancel_market_movers_summary`, and `clear_market_movers_cache` in `src-tauri-shell/src/database.rs` and `src-tauri-shell/src/main.rs`.
- Minimal `pub(crate)` / `pub(super)` visibility exports in `adjusted_eod.rs`, `eod_data.rs`, `eod_data/read_time_mapping.rs` (added `load_all` + `ReadTimeMappingsBundle`), and `eod_data/symbol_resolution.rs`.

### 2. Disposable Sidecar Cache (`src-tauri-shell/src/database/market_movers_cache.rs`)
- Stored at `<db>/cache/market_movers_cache.sqlite` via `storage_paths` (rejects symlinks and Windows reparse points).
- Verifies `schema_version` and canonical `database_identity` (copied database folder starts empty).
- Keys entries by `SHA-256(basis | as_of_date)` with live composite `database_revision` covering main DB size/mtime, `db_stats`, `corporate_actions` rows/factors/dates, `adjusted_eod_sync_state`, `eod_binary_state` sidecar (read-only), `bhavcopy_recovery/sessions` manifest metadata, `read_time_date_map_v1:%`, and `intraday_partition_state`.
- Max `8` cached snapshots with LRU eviction; corruption/SQLite errors delete and recreate the sidecar silently as a miss. Supports `cache_only` startup hydration.

### 3. Desktop Bridge, Instant-Filter Store & Phase 1 UI Fixes
- Wired `getMarketMoversSummary`, `cancelMarketMoversSummary`, `clearMarketMoversCache`, and `onMarketMoversProgress` in `src/types/desktop.ts`, `src/platform/types.ts`, and `src/platform/tauriDesktop.ts`.
- Created `src/features/marketMovers/marketMoversSelector.ts` (synchronous in-memory filtering/sorting across exchange, `all-equity`/`indices`/`watchlist:${id}` scope, profile-default or explicit series, `minPrice`, `maxPrice`, `minVolume` auto-bypassed for indices, `minTurnover`, `hideExtremeMoves` at `|changePercent| >= 50`, and `searchQuery`; outputs `gainers`, `losers`, `volumeSurge`, `mostActive` with `turnover > 0`, filtered `breadth`, and exclusion counts).
- Replaced worker-based state in `marketMoversStore.ts` with `rawSummary`, `loadedDatabasePath`, `basis` (`adjusted` default / `raw`), DB-switch clear + `cacheOnly` hydration, same-DB `dirty` flag, zero-IPC client filters, and cancel-before-restart on basis change.
- Isolated progress subscription in `MarketMoversProgressBanner.tsx` and used `useShallow` (excluding `progress`) in `useDailyMarketMovers.ts`.
- Phase 1 fixes across `MarketMoversPanel.tsx`, `MarketMoverRow.tsx`, `MarketMoversFullView.tsx`, `MarketMoversFilterControls.tsx`, and `marketMoversStyles.ts`: outside-`pointerdown`/`Escape`/`scroll` dismissal + viewport clamping, `createChartTab()` + `loadInstrument(...)` (replacing `duplicateChartTab`), `React.memo` row with `!` extreme-move badge and `+` button outside ellipsized symbol span, dual warning display (`coverageWarning` and `incompleteUniverseWarning`), string-backed draft numeric inputs, safe `useMarketMoversExchanges`, compact `Adj / Raw` toggle, and duplicate sidebar header removal.
- Deleted legacy files: `marketMoversSnapshot.worker.ts`, `marketMoversSnapshotWorkerClient.ts`, `marketMoversSnapshotService.ts`, and `__tests__/marketMoversSnapshotService.test.ts`.

### 4. Phase 3 Trader Features
- **Compact Market Breadth Bar** (`src/features/marketMovers/MarketMoversBreadthBar.tsx`): live post-filter `▲ advances · ▼ declines · = unchanged`, `% adv`, and 4px proportional bar (`var(--green)`, `var(--border2)`, `var(--red)`).
- **Most Active (`Turnover`) Tab:** `MarketMoversTab` updated to `'gainers' | 'losers' | 'volume' | 'turnover'`; compact 4-tab row (`Gainers`, `Losers`, `Volume`, `Turnover`) in `MarketMoversPanel`, `"Most active (Turnover)"` option and `Turnover` column in `MarketMoversFullView`, and `formatCompactTurnover` + color-coded `% change` in `MarketMoverRow`.
- **`Add to Watchlist ▶` Context Submenu** (`src/features/marketMovers/MarketMoversContextMenu.tsx`): shared portalled menu in both Panel and FullView with hover/click submenu, `computeSubmenuPosition` right-edge left-flip and vertical clamp (submenu stays inside `menuRef` for safe clicking), calling `addToWatchlist` with toast feedback.
- **`Open Top N as One Tab`:** reuses `openWatchlistAsTab` (`src/features/watchlists/watchlistTab.ts`) and `MAX_CHARTS_IN_TAB` (`src/features/workspace/chartGroups.ts`) with dynamic titles (`buildMoversTabTitle`) and tooltips (`getOpenAsTabTooltip`).

## Backups
- `backups/pre_opencode_changes_20261229_104757_market-movers-rust-engine`
- `backups/pre_opencode_changes_20261229_110454_market-movers-test-updates`
- `backups/pre_opencode_changes_20261229_122116_market-movers-phase3`
- `backups/pre_opencode_changes_20261229_123249_market-movers-docs`

## Verification
- `rustfmt --edition 2021 --check` on all 8 changed/new Rust files: **PASS** (`RUSTFMT_EXIT=0`).
- `cargo test --manifest-path src-tauri-shell/Cargo.toml --lib market_movers -j 1`: **PASS** (`12 passed; 0 failed; 0 warnings`).
- `cargo check --manifest-path src-tauri-shell/Cargo.toml --bin eod-charting-platform-shell -j 1`: **PASS** (1 pre-existing `dead_code` warning in `corporate_action_imports/event_date_identity.rs`).
- `cargo test --manifest-path src-tauri-shell/Cargo.toml --lib -j 1`: `2,194 passed; 49 ignored; 7 failed` — all 7 failures are pre-existing unrelated Windows path issues in untouched modules (`6` in `bhavcopy::security_admission::tests` with `0x80070003`, `1` in `database::intraday_bar_store::tests::symbols_and_months_are_found_from_the_folders` with `Os { code: 267 }` on reserved directory name `CON`).
- `npm run typecheck:renderer`: **PASS**.
- `npx vitest run src/features/marketMovers src/features/charts/__tests__/tabsHoldChartsUX26.test.ts src/features/scanner/__tests__/frontendLayerBoundary.test.ts`: **PASS** (`7/7` files, `64/64` tests).
- `npx vitest run --exclude tmp/**`: **PASS** (`537 passed | 1 skipped / 538` files; `5,136 passed | 1 skipped / 5,137` tests).
- `npm run build:renderer`: **PASS** (`vite build` in `7.75s`; temporary `node_modules` junction removed afterward).
- Updated `src/features/charts/__tests__/tabsHoldChartsUX26.test.ts` (assert `createChartTab()`) and `src/features/scanner/__tests__/frontendLayerBoundary.test.ts` (guard `marketMoversSelector.ts`).

## Remaining Acceptance & Follow-Ups
- Commit / PR decision on `market_movers_rust_engine` (uncommitted; `src-tauri-shell/gen/schemas/{desktop,windows}-schema.json` were also updated by Tauri build script).
- Manual Windows portable rebuild in the main checkout to verify new IPC commands, sidecar caching, Phase 3 breadth/turnover/tab actions, submenu hover/flip, and 260–300px sidebar layout at runtime.
- Future candidates: 52W High/Low filter/view, historical "As of Date" picker, and live broker tick overlay.
