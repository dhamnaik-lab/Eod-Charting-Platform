# ACP-05C & ACP-09B — Recognizer Trading/Study Mode, Granular Drawing/Stage Controls & Causal Volume/Regime Outcome Breakdowns (15 December 2026 IST)

- **Branch:** `feat/acp05c-acp09b-recognizer-controls-and-breakdowns` (stacked on `feat/acp06b3-scanner-watchlist-action` @ `1c8c1247`)
- **Scope:** TypeScript / React-only completion of the remaining ACP-05 recognizer settings controls (Trading vs. Study Mode, per-stage checkboxes including `Expired`, Target display modes, and individual drawing element toggles) and ACP-09 causal outcome statistics breakdowns by Volume Confirmation and Market Regime. Zero Rust, `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `Cargo.toml`, `Cargo.lock`, database schema, or `build-info.json` edits.

## What Changed

1. **Toolbar Recognizer Preferences (`src/features/chartPatterns/toolbarPreferences.ts`, `src/store/uiStore.ts`, `src/components/Toolbar.tsx`, `src/components/ChartCanvas.tsx`):**
   - Added `recognizerMode` (`study` vs. `trading` actionable-only filter excluding `target-reached` / `failed` / `expired`), individual `enabledStages` checkboxes across all 8 lifecycle stages, `targetDisplay` (`all` / `awaiting` / `reached` / `none`), and granular `drawingOptions` (`showBoundaries`, `showLabels`, `showBreakoutLevels`, `showNecklines`, `showInvalidationLevels`, `showPivotPoints`).
   - Wired all controls into `ToolbarChartPatternSettingsModal` with `Reset Defaults` restoration and backward-compatible normalization for existing stored preferences.
   - Enforced `drawingOptions` and `targetDisplay` visibility inside `ChartCanvas.tsx` (`buildScannerOverlayDrawings`, `buildScannerPatternMapGeometryDrawings`, Pattern Map marker click, and Historical Pattern Explorer stepping).
2. **Causal Volume Confirmation & Market Regime Outcome Breakdowns (`src/features/chartPatterns/outcomeStats.ts`, `src/components/ScannerWindow.tsx`):**
   - Added strictly causal `classifyCausalVolumeConfirmation()` (`>= 1.5x` vs. `< 1.5x` vs. zero-volume index) and `classifyCausalMarketRegime()` (50-bar SMA + 20-bar slope truncated at `result.date` with zero future leakage).
   - Extended `computePatternOutcomeStats()` with `volumeBreakdowns` and `regimeBreakdowns` and rendered both summary tables inside the collapsible `Pattern Statistics (Causal)` panel in `ScannerWindow.tsx`.
3. **Tests (`src/features/chartPatterns/__tests__/recognizerControlsAndBreakdownsACP05C_09B.test.ts`, `src/features/chartPatterns/__tests__/qualityScoringAndOverlapACP04.test.ts`):**
   - Added unit tests covering legacy preference normalization, Trading vs. Study Mode, individual stage checkboxes, `ChartCanvas` drawing/target option visibility, causal volume/regime classification, aggregated breakdown stats, and `ScannerWindow.tsx` wiring.

## Next

- Verify GitHub Actions Renderer CI on Draft PR.
- Once green, merge the stacked ACP-06B + ACP-05C/09B branch (`feat/acp05c-acp09b-recognizer-controls-and-breakdowns`) into `main`.
