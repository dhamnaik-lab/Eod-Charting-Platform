# ACP-03 — Automatic Chart Pattern Recognition on Chart, Symbol, Timeframe & Basis Changes

> **Partly superseded (16 December 2026, CP-1).** A **Chart Patterns** click no longer turns auto mode on; it is a one-shot scan whose drawings clear on symbol/timeframe/tab change. Auto mode is switched only by the settings checkbox and saved under `eod-chart.auto-chart-patterns.enabled.v2`. See [CP-1](2026-12-16_CP1_TOOLBAR_CHART_PATTERNS_ONE_SHOT.md).

Date: 13 December 2026 (IST)
Branch: `feat/acp03-auto-chart-patterns-mode` (stacked on `feat/acp02-unify-toolbar-scanner` @ `446c8416`)
Base PR: `#221` (ACP-02)

## Problem

Even after ACP-01 (full historical drawing) and ACP-02 (unified Toolbar/Scanner evaluation + Native Rust fast path), the **Chart Patterns** toolbar button remained a one-shot scan command. Switching to another stock, changing timeframe, or toggling Adjusted/Raw turned patterns off until the user manually clicked **Chart Patterns** again.

## Change

1. **Persistent Auto Chart Patterns mode (`src/store/uiStore.ts`):**
   - Added `autoChartPatternsEnabled` (persisted in `localStorage` under `eod-chart.auto-chart-patterns.enabled.v1`, default `false`) plus `setAutoChartPatternsEnabled` and `toggleAutoChartPatterns`.
2. **Bounded LRU session cache (`src/features/chartPatterns/toolbarChartPatternCache.ts`):**
   - Added `buildToolbarChartPatternCacheKey()` and `createToolbarChartPatternCache(maxEntries = 24)`.
   - Cache hits require both an exact context key (`databasePath`, `exchange`, `symbol`, `timeframe`, `priceBasis`, sorted `scannerIds`, `minScore`) and exact `sourceBars` reference equality, guaranteeing instant 0 ms redraws when switching back to previously viewed symbols/tabs while automatically invalidating on any EOD data refresh, quote edit, or corporate-action reload.
3. **Indicator-style Auto Recognition lifecycle (`src/components/Toolbar.tsx`):**
   - Clicking **Chart Patterns** toggles `autoChartPatternsEnabled` ON/OFF so the chip stays active (`aria-pressed="true"`) across symbol, tab, timeframe, and price-basis navigation.
   - Added a debounced (`AUTO_CHART_PATTERN_DEBOUNCE_MS = 150ms`) auto-recognition effect that waits for chart hydration (`requestedInstrument` settled, `rawBars` loaded, not transitioning databases, and settings modal closed), skips intermediate symbols during rapid watchlist browsing, serves automatic revisits from the LRU cache, and runs silently (`silent: true`) without flooding toasts.
   - Manual clicks and **Scan Active Chart** (`forceRescan: true`) always perform a fresh scan and retain normal toast feedback.
   - Added an **Auto-recognize on symbol & timeframe changes** checkbox inside `ToolbarChartPatternSettingsModal`.
4. **Tests:**
   - Added `src/components/__tests__/ToolbarAutoChartPatternsACP03.test.tsx` (auto-recognition across symbol/timeframe/basis switches, rapid-browse debouncing, LRU cache hit + bar-refresh invalidation + OFF suppression, and LRU eviction tests).
   - Extended `src/store/__tests__/uiStore.test.ts` for `autoChartPatternsEnabled` persistence.
   - Updated `src/components/__tests__/ScannerChartRouting.test.ts` AST harness injections.

## Deliberately unchanged

- Zero Rust source (`src-tauri-shell/**`), `Cargo.toml`, `Cargo.lock`, or `src-tauri-shell/gen/build-info.json` changes.
- Zero changes to `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `ChartCanvas.tsx`, the 54 detector formulas/scores, raw `.eod` files, databases, or corporate-action workflows.

## Validation

- Pending GitHub Actions `Renderer CI` on the Draft PR (`tsc --noEmit`, full Vitest suite, Vite build).
- Portable Windows desktop acceptance after merge: enable **Chart Patterns**, arrow through 10+ stocks and toggle Daily/Weekly and Adjusted/Raw, confirming every stock automatically displays its historical patterns without re-clicking and flipping back to a prior stock renders instantaneously.
