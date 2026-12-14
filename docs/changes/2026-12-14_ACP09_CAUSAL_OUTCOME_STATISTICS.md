# ACP-09 — Strictly Causal Historical Pattern Outcome Statistics (TypeScript-only)

Date: 14 December 2026 (IST)
Branch: `feat/acp09-causal-outcome-statistics` (off `main @ e6a250a`)
Pre-edit backup: `backups/pre_opencode_changes_20261214_205604_acp09`

## What Changed

1. **Strictly causal outcome aggregation engine (`src/features/chartPatterns/outcomeStats.ts`):**
   - Added `computePatternOutcomeStats()`, `formatOutcomePct()`, `getInstrumentBarsKey()`, and `DEFAULT_OUTCOME_FORWARD_HORIZONS = [5, 10, 20, 60]`.
   - Enforces strict `asOfDate` truncation (`causalBars = bars.slice(0, asOfIndex + 1)`), skips results dated after `asOfDate`, prevents future-dated attached lifecycles from leaking when bars are absent, and delegates missing lifecycle evaluations to `evaluatePatternLifecycle(result, causalBars, { asOfDate })`.
   - Computes per-pattern-type and overall weighted totals:
     - `winRatePct` strictly over resolved trades (`target-reached / (target-reached + failed)`), keeping `expired`, `active` (`breakout`/`confirmed`/`retest`), `developing` (`developing`/`near-breakout`), and `unknown` counts completely separate.
     - `avgBarsToOutcome` over finite `lifecycle.barsToOutcome`.
     - Directional `5`/`10`/`20`/`60`-bar forward returns (`meanPct`, `count`) for directional post-breakout formations, honestly excluding incomplete forward windows (`null` when `count === 0`) rather than imputing `0`.
     - Directional `avgMfePct` / `avgMaePct` (`excursionCount`), bounded by `min(asOfIndex, outcomeDate)` and excluding zero-bar latest episodes (`excursionCount === 0` -> `null`).
2. **Scanner Window Pattern Statistics summary (`src/components/ScannerWindow.tsx`):**
   - Added a collapsible `Pattern Statistics (Causal)` panel (`data-testid="scanner-pattern-outcome-stats"`) above the results table when chart-pattern results exist, with an `Active chart only` scope toggle and database-guarded on-demand series hydration (`Compute Forward Returns & MFE/MAE`) matching `resultPriceBasis` and `toDate` cutoff (plus zero-IPC active-tab bar reuse when basis matches).
3. **Unit tests (`src/features/chartPatterns/__tests__/outcomeStatsACP09.test.ts`):**
   - Added 6 unit tests verifying zero future leakage across truncated vs extended bars, exact bullish & bearish forward returns and `outcomeDate`-bounded MFE/MAE, honest separation of `expired` and unresolved stages, zero-bar exclusion without imputation, multi-pattern aggregation/sorting, and `ScannerWindow.tsx` wiring.

## Verification (14 December 2026 IST)

- `npm.cmd run typecheck:renderer` — PASS
- `npx.cmd vitest run src/features/chartPatterns/__tests__/outcomeStatsACP09.test.ts src/components/__tests__/ScannerChartRouting.test.ts src/components/__tests__/ScannerOverlayGeometry.test.ts` — PASS (`3` files, `34` tests)
- `npm.cmd run test` — PASS (`323` passed / `1` pre-existing skipped (`readonlyChartParity.test.ts`); `2424` passed / `1` skipped tests)

## Deliberately Unchanged

- Zero edits to `src/engine/ChartEngine.ts`, `src/engine/Renderer.ts`, `src/engine/ScaleManager.ts`, `src/components/ChartCanvas.tsx`, `src/features/chartPatterns/lifecycle.ts`, `src-tauri-shell/**`, `src-tauri-shell/gen/build-info.json`, Corporate Actions, Bhavcopy, `.eod` write paths, or live `EOD DATABASE`.
