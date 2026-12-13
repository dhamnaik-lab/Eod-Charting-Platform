# ACP-04C: 520-Bar Window & Multi-Scale ZigZag Recognition (14 December 2026 IST)

- **Branch:** `feat/acp04c-520bar-multiscale-parity` (off `main @ 93dcba6`)
- **Scope:** Rust `native_scanner` + TypeScript `chartPatterns` parity expansion for 520-bar rolling windows and strictly causal multi-scale ZigZag Major (`250+` bar) base detection. Zero edits to `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `Cargo.toml`, `Cargo.lock`, or `build-info.json`.
- **Pre-edit backups:**
  - `backups/pre_opencode_changes_20261214_021948_acp04c-520bar-multiscale-parity`
  - `backups/pre_opencode_changes_20261214_022354_acp04c-rust-parity-test`
  - `backups/pre_opencode_changes_20261214_023741_acp04c-chip01-test`
  - `backups/pre_opencode_changes_20261214_023919_acp04c-control-docs`

## What Changed

1. **520-Bar Rolling Pattern Window (TS + Rust):**
   - Expanded `MAX_PATTERN_WINDOW_BARS` / `CHART_PATTERN_HISTORY_WINDOW_BARS` / `TOOLBAR_CHART_PATTERN_CONTEXT_BARS` (`src/features/chartPatterns/evaluation.ts`), `DEVELOPING_WINDOW_BARS` (`src/features/chartPatterns/developingPatterns.ts`), `ACTIVE_CHART_PATTERN_CONTEXT_BARS` (`src/components/Toolbar.tsx`), `ScannerWindow.tsx` `contextBars`, and Rust `PATTERN_MAX_WINDOW_BARS` (`src-tauri-shell/src/native_scanner/patterns.rs`) from `260` to `520` bars (within Rust `MAX_WINDOW_BARS = 5000`).
2. **Strictly Causal Multi-Scale ZigZag & Major (250+ Bar) Fallback Pass (TS + Rust Mirror):**
   - Added shared Major-base constants (`MAJOR_BASE_MIN_BARS = 260`, `MAJOR_BASE_LOOKBACK_BARS = 500`, `MAJOR_BASE_MIN_SPAN_BARS = 120`, `MAJOR_BASE_MAX_SPAN_BARS = 460`, `MAJOR_PIVOT_SCALES = [5, 10, 20]`) in `src/features/chartPatterns/constants.ts` and `src-tauri-shell/src/native_scanner/chart_patterns.rs`.
   - Mirrored `compute_atr_at`, `find_multi_scale_pivots`, and `find_swing_pivots` in Rust `chart_patterns.rs` identically to TypeScript `primitives.ts`.
   - Layered a Major-scale fallback pass (evaluated only when the short/medium pass returns no match and `bars.length >= 260`) across Double/Triple Top & Bottom (`latestComparablePivotSetup`), Head & Shoulders / Inverse H&S (`latestHeadShouldersSetup`), Ascending/Descending Triangles (`latestTriangleSetup`), Symmetrical Triangles (`latestSymmetricalTriangleSetup`), and Cup & Handle (`latestCupHandleSetup`), preserving 100% bit-for-bit parity on all 50 existing `NS-R3` fixtures.
3. **Parity Tests & 5,000-Bar Benchmark:**
   - Added `src/features/chartPatterns/__tests__/multiScaleMajorBasesACP04C.test.ts` and mirrored `acp04c_520bar_major_bases_match_typescript_parity` in `src-tauri-shell/src/native_scanner/parity.rs` covering deterministic `340`-bar Major Cup & Handle, `320`-bar Major Double Bottom (`>= 250`-bar pivot span), strict causality, and a single-symbol 5,000-bar historical scan benchmark (`6,875.67ms` isolated / `14,167.28ms` under parallel full-suite load in TS).
   - Updated `260 -> 520` context-bar assertions in `toolbarChartPatternUnificationACP02.test.ts`, `ScannerChartRouting.test.ts`, and `ToolbarChartPatternChipCHIP01.test.tsx`.

## Verification

- `rustfmt --edition 2021 --check src-tauri-shell/src/native_scanner/patterns.rs src-tauri-shell/src/native_scanner/chart_patterns.rs src-tauri-shell/src/native_scanner/parity.rs` — **PASS**
- `cargo check --manifest-path src-tauri-shell\Cargo.toml --target-dir "E:\TA Projects\EOD Charting Platform\target" --tests --offline --locked` — **PASS** (`46.96s`, **0 warnings**)
- `cargo test --manifest-path src-tauri-shell\Cargo.toml --target-dir "E:\TA Projects\EOD Charting Platform\target" --lib native_scanner:: --offline --locked -- --test-threads=1` — **PASS** (`163 passed; 0 failed; 0 ignored`, `21.72s`)
- `npm.cmd run typecheck:renderer` — **PASS**
- Focused Vitest (`multiScaleMajorBasesACP04C.test.ts`, `nativeChartPatterns50ParityNSR3.test.ts`, `toolbarChartPatternUnificationACP02.test.ts`, `ScannerChartRouting.test.ts`, `ScannerOverlayGeometry.test.ts`) — **PASS** (5 files, 40/40 tests)
- `npm.cmd run test` — **PASS** (323 passed | 1 skipped files, 2,422 passed | 1 skipped tests)
- `npm.cmd run build:renderer` — **PASS** (`5.58s`)
- `git diff --check` — **PASS**
