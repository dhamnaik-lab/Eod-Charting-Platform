# ACP-06B1 — Pattern Scanner Stage Summary Dashboard, Expanded Filters & Ready-Made Screens (15 December 2026 IST)

- **Branch:** `feat/acp06b1-pattern-scanner-dashboard` (off `main @ 07329809`)
- **Scope:** TypeScript / React-only enhancement to the EOD Scanner Window (`ScannerWindow.tsx`, `scannerChartPatternEnrichment.ts`, new `patternScannerPresets.ts`, and focused Vitest coverage). Zero Rust, `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `Cargo.toml`, `Cargo.lock`, database schema, or `build-info.json` edits.

## What Changed

1. **Granular Lifecycle Filtering & Stage Summary Counts (`src/features/scanner/scannerChartPatternEnrichment.ts`):**
   - Extended `ResultLifecycleStageFilter` additively with `forming`, `near-breakout`, `fresh-breakout`, `retest`, and `failed` while preserving all existing legacy buckets (`all`, `developing`, `active`, `target-reached`, `failed-expired`).
   - Added `summarizeLifecycleStageCounts()` to count chart-pattern results across `All Patterns`, `Forming`, `Near Breakout`, `Fresh Breakout`, `Retest`, `Target Reached`, and `Failed / Expired` without mixing in non-pattern rows.
2. **Ready-Made Screen Library & Expanded Pattern Filters (`src/features/scanner/patternScannerPresets.ts`):**
   - Added 7 one-click Ready-Made Screens (`Breakouts`, `Compression & VCP`, `Pullbacks & Retests`, `Bullish Reversals`, `Bearish Breakdowns`, `Continuations`, `Volume & Momentum`) mapped strictly to registered built-in scanner IDs. Selecting a screen configures scanners and developing-pattern toggle without auto-running.
   - Added causal UTC recency cutoff resolution (`All dates`, `Latest bar`, `Last 5 / 10 / 20 sessions`, `Last 3 months`, `Last 1 year`) anchored to the scan's latest result date.
   - Added `filterPatternScannerExtras()` supporting `Pattern Scale`, `Max Breakout Distance (%)`, `Min Volume Ratio (×)` (preserving zero-volume indices when unset), and `Period` recency filtering.
3. **Scanner Window Dashboard & Filter Wiring (`src/components/ScannerWindow.tsx`):**
   - Added **Ready-Made Screens** bar under `Daily Presets` in the `Run` tab.
   - Added clickable **Stage Summary Strip** (`data-testid="scanner-stage-summary-strip"`) above the Results filter bar when chart-pattern results exist, synchronized with the `Lifecycle` dropdown.
   - Added `Scale`, `Max Dist %`, `Min Vol ×`, `Period`, and `Reset filters` controls to the Results filter bar, and aligned `Min Score` filtering with `result.chartPattern?.qualityScore ?? result.score ?? 0`.
   - Preserved `ScannerWorkspaceConfig` compatibility (`recentOnly` stays synced), `handleRun` / `handleRunAlertScan` `databasePath` guards, Pattern Map, and Causal Pattern Statistics.
4. **Tests (`src/features/scanner/__tests__/patternScannerDashboardACP06B1.test.ts`):**
   - Added unit tests validating all Ready-Made Screen scanner IDs against the built-in catalog, stage-summary counting, legacy + granular lifecycle filters, scale/distance/volume filters (including zero-volume index retention), deterministic UTC recency cutoffs, and `ScannerWindow.tsx` test-ID wiring.

## Next

- Verify GitHub Actions Renderer CI on Draft PR.
- Proceed to **ACP-06B2** (Paginated Miniature Chart Cards view sharing lazy-hydrated EOD bars with Pattern Statistics) and **ACP-06B3** (Direct "Add to Watchlist" row/card action).
