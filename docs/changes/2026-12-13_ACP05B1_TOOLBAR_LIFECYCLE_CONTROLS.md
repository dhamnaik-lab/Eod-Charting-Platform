# ACP-05B1 — Toolbar Developing/Lifecycle Controls & Overlay Stage Metadata

Date: 13 December 2026 (IST)
Branch: `feat/acp05b1-toolbar-developing-lifecycle` (stacked on `feat/acp05-developing-patterns-and-lifecycle` @ `7b7a5fbc`)
Base PR stack: `#221` (ACP-02) → `#222` (ACP-03) → `#223` (ACP-02C) → `#224` (ACP-04) → `#225` (ACP-05A)

## What Changed

1. **Overlay & Pattern Map stage metadata (`src/store/uiStore.ts`, `src/features/scanner/scannerPatternMap.ts`):**
   - Added optional `lifecycleStage?: ChartPatternLifecycleStage` and `breakoutDistancePct?: number` to `ScannerChartOverlay` and `ScannerPatternMapEntry`, and forwarded both in `buildScannerPatternDrawingOverlay()`.
2. **Persisted Toolbar lifecycle preferences (`src/features/chartPatterns/toolbarPreferences.ts`):**
   - Added `showDeveloping: boolean` (default `true`) and `lifecycleFilter: 'all' | 'active-and-developing' | 'developing-only' | 'confirmed-only'` (default `'all'`) to `ToolbarChartPatternPreferences`.
   - Updated `applyToolbarChartPatternPreferences()` to filter cached results by `showDeveloping` and `lifecycleFilter` cleanly.
3. **Toolbar live developing/lifecycle wiring & Settings UI (`src/components/Toolbar.tsx`):**
   - Wired `detectDevelopingChartPatterns()` and `enrichPatternLifecycles()` into `handleRunChartPatternScan()` before caching in the ACP-03 LRU cache, so toggling **Show developing / near-breakout patterns** or **Lifecycle** re-filters instantaneously without re-scanning.
   - Added **Show developing / near-breakout patterns** checkbox and **Lifecycle** selector (`All stages`, `Active & Developing`, `Developing only`, `Confirmed only`) to `ToolbarChartPatternSettingsModal`.
   - Forwarded `lifecycleStage` and `breakoutDistancePct` into `showScannerChartOverlay()` and tagged developing patterns in scan toasts.
4. **Tests:**
   - Extended `src/features/chartPatterns/__tests__/developingAndLifecycleACP05.test.ts` for `showDeveloping`, `lifecycleFilter` modes, and `buildScannerPatternDrawingOverlay` stage forwarding.
   - Updated `src/features/chartPatterns/__tests__/qualityScoringAndOverlapACP04.test.ts` and `src/components/__tests__/ScannerChartRouting.test.ts`.

## Deliberately Unchanged

- Zero Rust changes (`src-tauri-shell/**`), `Cargo.toml`, `Cargo.lock`, `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, Corporate Actions, or databases.
- **ACP-05B2** (next PR) will wire `ChartCanvas.tsx` Option A visual styling (dashed developing, solid active, muted terminal) and `ScannerWindow.tsx` Pattern Detail lifecycle readouts.
