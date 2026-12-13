# ACP-02C — Decouple Scanner Window Data Lookback from Search Mode

Date: 13 December 2026 (IST)
Branch: `feat/acp02c-decouple-scanner-lookback-history` (stacked on `feat/acp03-auto-chart-patterns-mode` @ `23e8afe4`)
Base PR stack: `#221` (ACP-02) → `#222` (ACP-03)

## Problem

In `ScannerWindow.tsx`, choosing a bounded lookback (`250`, `800`, `2,000` bars) silently forced `evaluateHistory: false` (latest bar only). Historical pattern evaluation was only reachable by selecting **All history (historical matches)**, forcing full multi-decade scans even when the trader only wanted historical occurrences from the last 1–3 years. Conversely, loading all history could not run a latest-bar-only check.

## Change

1. **Decoupled config helpers (`src/features/scanner/scannerRunConfig.ts`):**
   - Added `ScannerSearchMode` (`'latest' | 'historical'`), `DEFAULT_SCANNER_SEARCH_MODE`, `SCANNER_LOOKBACK_PRESETS` (`250 / 800 / 2,000`), `getLookbackPresetValue()`, `parseLookbackPresetSelection()`, `isHistoricalSearchMode()`, `resolveScannerSearchMode()` (with backward-compatible legacy migration when `searchMode` is absent and `lookbackBars === null`), and `estimateHistoricalEndpointsForLookback()`.
2. **Workspace persistence (`src/features/scanner/scannerWorkspace.ts`, `src/features/app/appSettingsService.ts`):**
   - Added optional `searchMode?: 'latest' | 'historical'` to `ScannerWorkspaceConfig` and defaulted it to `'latest'` in `DEFAULT_SETTINGS`.
   - `normalizeScannerWorkspaceConfig()` preserves explicit `searchMode` values independently of `lookbackBars` while migrating legacy workspaces with `lookbackBars: null` and no `searchMode` to `'historical'`.
3. **Scanner Window UI & run wiring (`src/components/ScannerWindow.tsx`):**
   - Replaced the coupled **Load Bars** dropdown with two explicit controls:
     - **Data Lookback** (`250 bars (~1 yr)`, `800 bars (~3 yrs)`, `2,000 bars (~8 yrs)`, `Custom bars`, `All history`) + numeric input.
     - **Search Mode** (`Latest bar only` vs `Historical matches (grouped)`).
   - Wired `evaluateHistory` from `searchMode` independently of `lookbackBars` across both Native Rust (`runNativeOrTypeScriptScannerBatch`) and TypeScript (`runCoreEodScannerBatch`), workload estimation, native capability hints, `recentOnly` auto-clear, and the historical evaluation banner.
   - Kept the Alerts tab strictly latest-bar (`evaluateHistory: false`) while sharing the same `Data Lookback` preset options.
4. **Tests:**
   - Extended `src/plugins/scanner/__tests__/scannerWorkspace.test.ts` for decoupled `searchMode` normalization and legacy `lookbackBars: null` migration.
   - Extended `src/plugins/scanner/__tests__/scannerHistory.test.ts` covering lookback presets, search-mode resolution, bounded historical endpoint estimation, bounded `30`-bar historical scans (`evaluateHistory: true`), latest-only full-history scans (`lookbackBars: null, evaluateHistory: false`), and native Rust eligibility (`canRunNatively`).

## Deliberately unchanged

- Zero Rust source changes (`src-tauri-shell/src/native_scanner/scan.rs` already executes both bounded `Some(N)` and paged `None` historical pattern scans).
- Zero changes to `Cargo.toml`, `Cargo.lock`, `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `ChartCanvas.tsx`, Corporate Actions, or databases.

## Validation

- Pending GitHub Actions `Renderer CI` on the Draft PR (`tsc --noEmit`, full Vitest suite, Vite build).
- Portable Windows desktop acceptance after merge: in **Scanner Window → Standard Scan**, test `250 bars + Historical matches (grouped)` (verifying historical matches are bounded to ~1 year and unlock Historical Pattern Map) and `All history + Latest bar only` (verifying only latest-bar matches are returned).
