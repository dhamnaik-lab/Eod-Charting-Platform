# ACP-02 — unify Toolbar & Scanner chart pattern evaluation and wire Native Rust fast path

Date: 13 December 2026 (IST)
Branch: `feat/acp02-unify-toolbar-scanner`
Base: `main` `5543315ad62d86e1876a58d6d70028a91766a435` (PR `#220` ACP-01 merged)

## Problem

After ACP-01 drew every historical pattern on the chart, Toolbar **Chart Patterns** and **Scanner Window → Active Chart → All History** could still report different patterns on the same symbol because:

1. **Window drift:** Toolbar used a `220`-bar rolling context whereas Scanner Window and Native Rust use `260` bars.
2. **Grouping divergence:** Toolbar emitted per-bar `matchCount: 1` rows and suppressed different patterns in the same family within 12 bars, whereas Scanner Window and Native Rust group consecutive runs per `scannerId:direction` (`HistoricalGroups`).
3. **Hidden score floor & default-list drift:** `resolveToolbarChartPatternSelection()` applied a hidden `minScore = 65` (dropping enabled patterns like `Rectangle/Range` at score `62`) and defaulted to 44 IDs while the Toolbar Settings modal defaulted to 40 IDs.
4. **Worker-only Toolbar path:** Eligible Daily Raw and Canonical Adjusted (`eod_adjusted/`) toolbar scans did not use the existing Native Rust historical pattern executor.

## Change

1. **Unified evaluation & selection (`src/features/chartPatterns/evaluation.ts`, `src/components/Toolbar.tsx`):**
   - Aligned `TOOLBAR_CHART_PATTERN_CONTEXT_BARS` and `ACTIVE_CHART_PATTERN_CONTEXT_BARS` to `260` bars (`MAX_PATTERN_WINDOW_BARS`).
   - Extracted shared `evaluateChartPatternHistory()` so `evaluateToolbarChartPatterns()` uses the exact same `260`-bar window and consecutive-run `scannerId:direction` episode grouping as `evaluateChartPatterns()` and Rust `HistoricalGroups`, sorted deterministically (`date desc, scannerId asc, direction asc`).
   - Moved `DEFAULT_TOOLBAR_CHART_PATTERN_IDS` (40 confirmed macro patterns) into `evaluation.ts` as the single source of truth (re-exported from `Toolbar.tsx`) and removed the hidden `minScore = 65` floor (`TOOLBAR_CHART_PATTERN_DEFAULT_MIN_SCORE = 0`).
   - Aligned synchronous `runActiveChartPatternScan()` in `Toolbar.tsx` to the exact same `260`-bar window, default list, zero-cutoff rule, and consecutive-run grouping while preserving `clusterNearbyMacroResults` / `clusterToolbarChartPatternResults` exports.
2. **Native Rust fast path with fail-closed TS Worker fallback (`src/features/chartPatterns/toolbarChartPatternService.ts`, `src/components/Toolbar.tsx`):**
   - Eligible Daily (`timeframe === 'D'`) Raw and Canonical Adjusted (`adjusted: true, includeDividendAdjustments: false, includeRightsAdjustments: true`) scans invoke `runNativeOrTypeScriptScannerBatch` with `lookbackBars: null` and `evaluateHistory: true` (enabling Rust `scan_full_pattern_history` across >5,000-bar histories) without spawning a Web Worker.
   - Non-Daily timeframes (`W`/`M`/`Q`/`Y`), non-canonical adjustments (Dividends ON / Rights OFF), stale/uninitialized `eod_adjusted/`, older shells, `RUN_ALREADY_ACTIVE`, or native target errors fail closed to the TypeScript Web Worker.
   - `DATABASE_CHANGED` (ABA revision guard) and user cancellations stop cleanly without falling back to TypeScript.
3. **Tests:**
   - Added `src/features/chartPatterns/__tests__/toolbarChartPatternUnificationACP02.test.ts` covering Toolbar↔Scanner exact parity, `Rectangle/Range` (62) survival, Native Rust fast path, fail-closed worker fallbacks, and `DATABASE_CHANGED` cancellation safety.
   - Updated `toolbarChartPatternWorkerCHIP01.test.ts`, `ToolbarChartPatternChipCHIP01.test.tsx`, and `ScannerChartRouting.test.ts` for the unified `260`-bar / `minScore: 0` / service wiring.

## Deliberately unchanged

- Zero Rust source, `Cargo.toml`, `Cargo.lock`, `src-tauri-shell/gen/build-info.json`, or native scan contract changes.
- Zero changes to `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `ChartCanvas.tsx`, the 54 detector formulas/scores, raw `.eod` files, databases, or corporate-action flows.

## Validation

- Pending GitHub Actions `Renderer CI` on the Draft PR (`tsc --noEmit`, full Vitest suite, Vite build).
- Portable Windows desktop acceptance after merge: compare **Toolbar → Chart Patterns** vs **Scanner Window → Active Chart → All History** on `RELIANCE`/`NIFTY` (Daily Adjusted, Daily Raw, Weekly Adjusted) and verify identical historical episodes.
