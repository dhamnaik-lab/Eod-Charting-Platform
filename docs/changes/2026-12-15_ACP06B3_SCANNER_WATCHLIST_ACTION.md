# ACP-06B3 — Direct "Add to Watchlist" Action in Scanner Table & Chart Cards (15 December 2026 IST)

- **Branch:** `feat/acp06b3-scanner-watchlist-action` (stacked on `feat/acp06b2-pattern-chart-cards` @ `883cff3e`)
- **Scope:** TypeScript / React-only enhancement adding one-click **Add to Watchlist** controls to both `ScannerWindow.tsx` Table View rows and `<PatternChartCard />` footers while protecting official source-linked watchlists from manual mutation. Zero Rust, `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `Cargo.toml`, `Cargo.lock`, database schema, or `build-info.json` edits.

## What Changed

1. **Stateless Watchlist Action Menu (`src/components/ScannerWatchlistMenu.tsx`):**
   - Added `getEditableLocalWatchlists()` excluding `sourceMeta.sourceType === 'official'` watchlists so imported official lists remain read-only.
   - Added `isInstrumentInWatchlist()` performing exchange-scoped, case-insensitive duplicate detection.
   - Added compact stateless `<ScannerWatchlistMenu />` (`data-testid="scanner-add-watchlist-select"`) displaying `+ Watchlist`, marking existing memberships with `✓` (disabled), and cleanly disabling with a tooltip when no editable local watchlists exist or no database is open.
2. **Chart Card & Grid Integration (`src/components/PatternChartCard.tsx`, `src/components/PatternChartCardGrid.tsx`):**
   - Added optional `editableWatchlists`, `watchlistActionDisabled`, and `onAddToWatchlist` props and rendered `<ScannerWatchlistMenu />` beside `Open Chart` and `Alert`.
3. **Scanner Window Wiring (`src/components/ScannerWindow.tsx`):**
   - Wired `useChartStore((state) => state.addToWatchlist)` through `handleAddResultToWatchlist()` with active-database guard, local-watchlist guard, duplicate-membership short-circuit, post-write database-switch check, and status/toast feedback.
   - Added `<ScannerWatchlistMenu />` to both Table View rows and `<PatternChartCardGrid />`.
4. **Tests (`src/components/__tests__/ScannerWatchlistActionACP06B3.test.ts`):**
   - Added unit tests covering official-watchlist filtering, case-insensitive exchange-scoped duplicate checks, `ScannerWatchlistMenu` rendering/callbacks/disabled states, `PatternChartCard` wiring, and `ScannerWindow.tsx` integration.

## Next

- Verify GitHub Actions Renderer CI on Draft PR.
- Once green, the full **ACP-06B** stack (`ACP-06B1` → `ACP-06B2` → `ACP-06B3`) is ready to sync docs and merge into `main`.
