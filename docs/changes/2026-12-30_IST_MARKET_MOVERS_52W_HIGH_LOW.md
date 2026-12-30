# Market Movers 52-Week High / Low — 30 December 2026 IST

- **Branch / worktree:** `feat/market-movers-52w-high-low` (`C:\Users\dharm\.gemini\antigravity\worktrees\EOD Charting Platform\market_movers_rust_engine`, branched from `origin/main @ 6ab1f77f`). Merged on 30 December in [PR #452](https://github.com/dhamnaik-lab/TickAnvil/pull/452), `main @ 05a188fc`. Not looked at in the application yet.
- **Backup:** `backups/pre_opencode_changes_20261230_023014_market-movers-52w-high-low`.
- **Scope:** Added exact 52-week High / Low support across the Rust Market Movers engine, sidecar cache, instant-filter selector, Sidebar 2-row tab bar, and Full View side-by-side tables.

## Changes
- **Rust engine (`src-tauri-shell/src/database/market_movers.rs`):**
  - Raised `FETCH_LIMIT_BARS` from `29` to `374` (`MAX_BARS_FOR_52W = 366` + `SCAN_PADDING_BARS = 8`) for full 365-day lookback in one bounded binary tail seek across 5-, 6-, and 7-day markets.
  - Added `high_52w: Option<f64>`, `low_52w: Option<f64>`, `is_52w_high: bool`, and `is_52w_low: bool` (`#[serde(default)]`) to `MarketMoverSummaryRow`.
  - Added `compute_52w_metrics(&bars)` over `[latest_date - 365 days, latest_date]` requiring at least `120` valid positive OHLC bars (`MIN_BARS_FOR_52W = 120`, `EPSILON_52W = 1e-9`). Short-history IPOs return `None` / `false` while staying in normal tabs.
  - Added 3 Rust unit tests: `fifty_two_week_window_boundary_and_exact_hits`, `fifty_two_week_excludes_symbols_with_fewer_than_120_bars`, and `fifty_two_week_adjusted_vs_raw_split_parity`.
- **Sidecar cache (`src-tauri-shell/src/database/market_movers_cache.rs`):**
  - Bumped `CACHE_SCHEMA_VERSION` from `"1"` to `"2"` so older cached snapshots rebuild cleanly with 52W fields.
  - Added `old_schema_version_rebuilds_cleanly` unit test.
- **Types & selector (`src/types/desktop.ts`, `src/features/marketMovers/{marketMoversTypes,marketMoversSelector}.ts`):**
  - Added `high52w`, `low52w`, `is52wHigh`, `is52wLow` to `MarketMoverSummaryRow` and `NormalizedMoverRecord`.
  - Extended `MarketMoversTab` (`| 'high52w' | 'low52w'`) and `MarketMoversView` (`highs52w`, `lows52w`).
  - Filtered exact hits after all existing filters, sorted by `% change` descending (`highs52w`) and ascending (`lows52w`), with `buildMoversTabTitle` returning `52W Highs` / `52W Lows`.
- **UI (`MarketMoverRow.tsx`, `MarketMoversPanel.tsx`, `MarketMoversFullView.tsx`):**
  - Sidebar uses a 2-row 3-column tab grid (Row 1: `Gainers · Losers · Volume`; Row 2: `Turnover · 52W High · 52W Low`) and moves `Top 5/10/20` into the scope toolbar row before `Open as tab`.
  - `MarketMoverRow` displays subtle `H <price>` / `L <price>` sub-lines below `% change` for 52W tabs.
  - `MarketMoversFullView` adds `"52W High / Low"` rendering side-by-side `52W HIGHS` and `52W LOWS` tables with `52W High` / `52W Low` columns and empty-state row message.
- **Tests:** Updated mock builders across all 6 Market Movers test files and added 52W selector/row/title/FullView assertions.
