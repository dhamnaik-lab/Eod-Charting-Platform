# ACP-06: Pattern Scanner UI & Lifecycle Readout (14 December 2026 IST)

- **Branch:** `feat/acp06-pattern-scanner-lifecycle-ui` (off `main @ 93dcba6`)
- **Scope:** TypeScript-only Scanner Window parity with ACP-04 (causal `qualityScore`, `patternScale`) and ACP-05 (developing/near-breakout candidates, causal post-breakout `lifecycle`). Zero Rust, `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, or `build-info.json` edits.
- **Pre-edit backups:**
  - `backups/pre_opencode_changes_20261214_013154_acp06-pattern-scanner-lifecycle-ui` (`ScannerWindow.tsx`)
  - `backups/pre_opencode_changes_20261214_013554_acp06-price-basis-developing` (`scannerChartPriceBasis.ts`)
  - `backups/pre_opencode_changes_20261214_013819_acp06-scan-db-binding-test` (`scanDatabaseBinding.test.ts`)
  - `backups/pre_opencode_changes_20261214_013953_acp06-control-docs` (root control docs)

## What Changed

1. **Scanner Chart-Pattern Enrichment (`src/features/scanner/scannerChartPatternEnrichment.ts`):**
   - Added `enrichScannerChartPatternResults` to enrich Scanner Window chart-pattern results (both Native Rust and TypeScript paths) with causal `qualityScore`/`patternScale` (`enrichChartPatternResults`), causal post-breakout `lifecycle` (`enrichPatternLifecycles`), and optional latest-bar `developing`/`near-breakout` candidates (`detectDevelopingChartPatterns`).
   - Preserves `databasePath` binding, `shouldCancel`/`databaseGuard` cancellation, canonical adjusted/raw `priceBasis` tagging, and `toDate`/`lookbackBars` causality. Skips bar loading completely when no chart-pattern scanners are selected or matched.
   - Added `ResultLifecycleStageFilter` (`all`, `developing`, `active`, `target-reached`, `failed-expired`), `matchesLifecycleStageFilter`, `formatPatternScaleLabel`, `formatBreakoutDistance`, and `formatLifecycleStageBadgeText`.
2. **Scanner Window Lifecycle Controls & Pattern Detail Readout (`src/components/ScannerWindow.tsx`):**
   - Added `Include developing patterns` toggle in Run controls (default ON when chart-pattern scanners are selected) and wired post-scan enrichment inside `handleRun` under `databaseGuard`.
   - Added **Lifecycle** stage filter dropdown in Results (`All`, `Developing / Near Breakout`, `Active Breakout / Retest`, `Target Reached`, `Failed / Expired`).
   - Surfaced **Lifecycle Stage** badge, **Breakout Distance (`%` / `ATR`)**, **Pattern Scale**, and dynamic **Quality Score** in the **Pattern Detail** result view and `formatPatternDetails`.
   - Removed the stale Pattern Map text (*"Developing is reserved for a later candidate-output phase"*) and updated Pattern Map status messaging for mixed confirmed/developing episodes.
   - Forwarded `lifecycleStage` and `breakoutDistancePct` in `handleShowOnChart`.
3. **Developing Overlay Price-Basis Alignment (`src/features/scanner/scannerChartPriceBasis.ts`):**
   - Updated `resolveScannerOverlayPriceBasis` so same-basis `developing`/`near-breakout` overlays clicked from Scanner Window render on the chart instead of falling through to the confirmed-only `runChartPatternScanner` re-evaluator (while still rejecting cross-basis mismatches).
4. **Tests (`src/components/__tests__/ScannerWindowLifecycleACP06.test.ts`, `src/plugins/scanner/__tests__/scanDatabaseBinding.test.ts`):**
   - Added 7 focused ACP-06 tests covering enrichment, zero-overhead skip for non-pattern scans, `shouldCancel`/`databaseGuard` abort, all 5 lifecycle filter buckets, stale-copy removal, Pattern Detail formatting, and `handleShowOnChart` lifecycle forwarding.
   - Updated `scanDatabaseBinding.test.ts` to assert all 3 `databasePath: scanDatabasePath` bindings inside `handleRun`.

## Verification

- `npm.cmd run typecheck:renderer` — **PASS**
- `npx.cmd vitest run src/components/__tests__/ScannerWindowLifecycleACP06.test.ts src/components/__tests__/ScannerChartRouting.test.ts src/components/__tests__/ScannerOverlayGeometry.test.ts` — **PASS** (3 files, 35/35 tests)
- `npm.cmd run test` — **PASS** (323 passed | 1 skipped files, 2,425 passed | 1 skipped tests)
- `npm.cmd run build:renderer` — **PASS** (`vite build` in 6.23s)
- `& '.\scripts\validate-change.ps1' -Profile docs` — **0 ACP-06 link errors** (exited 1 in linked worktree solely on pre-existing `HANDOFF.md` reference to untracked `tmp/fixtures/Phase4-TrackC-Walkthrough-20261213/launch_track_c_auto.ps1`); `git diff --check` — **PASS**
