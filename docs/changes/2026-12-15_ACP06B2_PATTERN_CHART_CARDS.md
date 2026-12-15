# ACP-06B2 — Paginated Miniature Chart Cards (`Table View | Chart Cards`) (15 December 2026 IST)

- **Branch:** `feat/acp06b2-pattern-chart-cards` (stacked on `feat/acp06b1-pattern-scanner-dashboard` @ `5d11f048`)
- **Scope:** TypeScript / React-only visual Pattern Scanner upgrade adding lightweight SVG miniature chart cards with auto-drawn pattern overlays, 12/20-card pagination, and lazy database-guarded EOD bar hydration shared with Causal Pattern Statistics. Zero Rust, `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `Cargo.toml`, `Cargo.lock`, database schema, or `build-info.json` edits.

## What Changed

1. **Pure Mini-Chart SVG Geometry & Pagination (`src/features/scanner/miniChartCardGeometry.ts`):**
   - Added `sliceMiniChartBars()` focusing each card on the pattern's start-to-end window with padding (capped at `140` bars, anchored to the breakout/latest bar).
   - Added `buildMiniChartCardScene()` projecting OHLC candles, pattern zones, trendlines, Breakout/Target/Stop/Support/Resistance/Neckline levels, and pivot markers into normalized SVG coordinates using ACP-05B2 lifecycle styling (dashed developing/near-breakout without premature breakout markers, solid active breakouts/retests, muted/dotted terminal states).
   - Added `paginatePatternResults()` and `mergeBoundedBarCache()` (`SHARED_BAR_CACHE_MAX_ENTRIES = 64`).
2. **Chart Card Components (`src/components/PatternChartCard.tsx`, `src/components/PatternChartCardGrid.tsx`):**
   - Added theme-token pure SVG `<PatternChartCard />` showing `EXCHANGE:SYMBOL`, pattern name, lifecycle badge, miniature EOD chart preview (or loading/unavailable placeholder), quality/distance/scale/level chips, match date, and `Open Chart` / `Alert` actions.
   - Added `<PatternChartCardGrid />` with responsive CSS grid layout, `12 / 20` per-page selector, and top/bottom `Prev` / `Next` pagination controls.
3. **Scanner Window Layout Toggle & Shared Lazy Bar Hydration (`src/components/ScannerWindow.tsx`):**
   - Added `[Table View] [Chart Cards]` toggle (`data-testid="scanner-results-layout-toggle"`, default `Table View` to preserve existing workflows/tests).
   - Wired lazy page-only bar hydration (`cardBarsHydrationIdRef` + `createScanDatabaseGuard`) fetching only the unique symbols visible on the current card page, sharing the bounded 64-symbol bar cache with ACP-09 Causal Pattern Statistics and clearing cleanly on DB or price-basis changes.
4. **Tests (`src/components/__tests__/PatternChartCardsACP06B2.test.ts`):**
   - Added unit tests covering bar window slicing/capping, SVG scene projection and lifecycle styles, pagination clamping, 64-entry LRU cache eviction, `PatternChartCard` / `PatternChartCardGrid` rendering & callbacks, and `ScannerWindow.tsx` wiring.

## Next

- Verify GitHub Actions Renderer CI on Draft PR.
- Proceed to **ACP-06B3** (Direct "Add to Watchlist" action across Table View & Chart Cards) and sync control docs before merging the stacked ACP-06B PRs together into `main`.
