# ACP-08 — On-Chart Historical Pattern Explorer (TypeScript-only)

Date: 14 December 2026 (IST)
Branch: `feat/acp08-historical-pattern-explorer` (off `main @ e6a250a`)
Pre-edit backup: `backups/pre_opencode_changes_20261214_201623_acp08`

## What Changed

1. **Pure explorer orchestration & episode aggregation (`src/features/scanner/historicalPatternExplorer.ts`):**
   - Added `buildHistoricalPatternEpisodes()`, `resolveActiveEpisodeIndex()`, `stepHistoricalPatternIndex()`, `computeCenteredViewportStart()`, `buildExplorerScannerChartOverlay()`, `shouldShowHistoricalPatternExplorer()`, and context-matching helpers (`matchesExplorerContext`, `getEpisodeIdentityKey`, `isOverlayInPatternMapEntries`).
   - Merges `scannerPatternMap.entries` with any non-map primary `scannerChartOverlay` (including retained `bestResult` excluded from `mapEntries` by `Toolbar.tsx`) scoped strictly to `(instrument, timeframe, databasePath)`, deduplicates by episode identity, infers `patternStartDate` from pattern geometry when needed, and sorts chronologically ascending.
   - `computeCenteredViewportStart()` centers the viewport on the pattern midpoint when the formation fits `<= 80%` of `visibleSpan` (otherwise on the breakout/completion bar) and clamps to `[0, maxScrollStart]` without changing zoom (`visibleSpan`).
   - `buildExplorerScannerChartOverlay()` preserves `lifecycleStage`, `breakoutDistancePct`, `priceBasis`, `databasePath`, `timeframe`, `score`, `levels`, and `geometry`, and enforces `editable: false` so stepping onto `range` formations never auto-promotes them into saved drawings.
2. **Quality score preservation (`src/features/scanner/scannerPatternMap.ts`):**
   - Updated `buildScannerPatternMapEntries()` to store `pattern.qualityScore ?? result.score` on `ScannerPatternMapEntry.score`.
3. **Compact on-chart explorer UI & wiring (`src/components/HistoricalPatternExplorer.tsx`, `src/components/ChartCanvas.tsx`):**
   - Added `HistoricalPatternExplorer`: high-density price-pane pill with `Prev` (`‹`), `N / Total` counter, `Next` (`›`), `Latest`, pattern name, date, `Q<score>` badge, and lifecycle stage badge (with `breakoutDistancePct` for developing/near-breakout stages), blocking pointer/wheel propagation to keep zoom/scroll/drawing intact.
   - Wired `HistoricalPatternExplorer` in `ChartCanvas.tsx`, visible only when `autoChartPatternsEnabled` or a matching `scannerPatternMap` is active with `>= 1` episode; stepping updates `selectScannerPatternMapEntry`, scrolls viewport via `scrollToViewportStart`, and sets `showScannerChartOverlay(buildExplorerScannerChartOverlay(episode))`.
4. **Tests (`src/components/__tests__/HistoricalPatternExplorerACP08.test.ts`):**
   - Added 8 tests covering `qualityScore` retention in Pattern Map entries, chronological aggregation/deduplication/multi-chart isolation, `Prev`/`Next`/`Latest` step clamping (including `latest-only`), midpoint/breakout viewport centering, `editable: false` + metadata preservation on explorer overlays, visibility gating, React markup/button interactions/event isolation, and `ChartCanvas.tsx` wiring.

## Verification (14 December 2026 IST)

- `npm.cmd run typecheck:renderer` — PASS
- `npx.cmd vitest run src/components/__tests__/HistoricalPatternExplorerACP08.test.ts src/components/__tests__/ScannerChartRouting.test.ts src/components/__tests__/ScannerOverlayGeometry.test.ts` — PASS (`3` files, `36` tests)
- `npm.cmd run test` — PASS (`323` passed / `1` pre-existing skipped (`readonlyChartParity.test.ts`); `2426` passed / `1` skipped tests)
- `npm.cmd run build:renderer` — PASS (`879` modules)

## Deliberately Unchanged

- Zero edits to `src/engine/ChartEngine.ts`, `src/engine/Renderer.ts`, `src/engine/ScaleManager.ts`, `src/components/Toolbar.tsx`, `src-tauri-shell/**`, `src-tauri-shell/gen/build-info.json`, Corporate Actions, Bhavcopy, `.eod` write paths, or live `EOD DATABASE`.
