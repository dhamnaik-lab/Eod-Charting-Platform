# ACP-07: New Chart Pattern Setup Families — VCP, Base-on-Base & Breakout-Retest (14 December 2026 IST)

- **Branch:** `feat/acp07-vcp-base-retest-patterns` (off `main @ 93dcba6`)
- **Scope:** Added 3 dedicated, non-repainting chart-pattern setup families across TypeScript (`chartPatterns`, `developingPatterns`, `nativeScanContract`, `nativeScanAst`) and Rust `native_scanner` (`ast.rs`, `patterns.rs`, `chart_patterns.rs`, `parity.rs`), expanding total natively supported pattern IDs `98 -> 101` (57 chart patterns + 44 candlesticks; 116 total built-in rules <= `MAX_RULES = 120`). Zero edits to `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `Cargo.toml`, `Cargo.lock`, or `build-info.json`.
- **Pre-edit backups:**
  - `backups/pre_opencode_changes_20261214_024228_acp07-vcp-base-retest`
  - `backups/pre_opencode_changes_20261214_024236_acp07-complex-bases-handler`
  - `backups/pre_opencode_changes_20261214_025450_acp07-native-scan-ast`
  - `backups/pre_opencode_changes_20261214_025548_acp07-nsr3-fixture-gen`
  - `backups/pre_opencode_changes_20261214_025729_acp07-count-tests`
  - `backups/pre_opencode_changes_20261214_025912_acp07-control-docs`

## What Changed

1. **Three New Non-Repainting Setup Families (TS + Rust Mirror):**
   - **`chart_vcp_volatility_contraction` (VCP — Volatility Contraction Pattern, `minBars: 35`):** Prior uptrend (`>= 10%`), overhead resistance (`>= 2` touches), 3 strictly contracting volatility stages (`T1 >= 8%`, `T2 < T1 * 0.85`, `T3 < T2 * 0.85`, `T3 <= 8%`), volume dry-up (`vol3 <= vol1 * 0.9` when volume > 0), bullish pivot breakout, 3 contraction `zones` (`T1`/`T2`/`T3`), resistance + rising-lows `trendLines`, pivot markers, and measured `targetProjection`.
   - **`chart_base_on_base` (Base-on-Base, `minBars: 45`):** First range-bound consolidation (`<= 18%` width), `>= 8%` midpoint advance, tight upper base (`<= 14%` width) holding `>= 97%` of Base 1 high, bullish breakout above Base 2 high, 2 stacked base `zones`, resistance/support `trendLines`, and `targetProjection`.
   - **`chart_breakout_retest` (Breakout-Retest, `minBars: 30`):** Prior range-bound base (`<= 20%` width, `>= 2` resistance touches), confirmed breakout bar (`close > resistance * 1.005`), controlled pullback retesting resistance (`low <= resistance * 1.02`) while holding `>= 97%` of resistance, bullish bounce candle, prior base `zone`, polarity-flip `trendLine`, `BO`/`RT` pivot markers, and `targetProjection`.
2. **Developing / Near-Breakout Support (`developingPatterns.ts`):**
   - Added latest-bar pre-breakout detection for all 3 new families reusing `latestVcpSetup(bars, false)`, `latestBaseOnBaseSetup(bars, false)`, and `latestBreakoutRetestSetup(bars, false)`.
3. **Native Registration & Parity (`nativeScanContract.ts`, `nativeScanAst.ts`, `ast.rs`, `patterns.rs`, `chart_patterns.rs`, `parity.rs`):**
   - Registered all 3 IDs in `NATIVE_SUPPORTED_PATTERN_IDS` / `SUPPORTED_PATTERN_IDS` / `NATIVE_PATTERN_IDS` (`98 -> 101`) while keeping `MAX_RULES = 120` sufficient for all 116 built-in rules in one native pass (`wp07b` PASS).
   - Added `src/features/chartPatterns/__tests__/acp07NewPatternFamilies.test.ts` and mirrored `acp07_vcp_base_on_base_and_breakout_retest_match_typescript_parity` in `src-tauri-shell/src/native_scanner/parity.rs`.

## Verification

- `rustfmt --edition 2021 --check` on all 6 changed `.rs` files — **PASS**
- `cargo check --manifest-path src-tauri-shell\Cargo.toml --target-dir "E:\TA Projects\EOD Charting Platform\target" --tests --offline --locked` — **PASS** (`16.66s`, **0 warnings**)
- `cargo test --manifest-path src-tauri-shell\Cargo.toml --target-dir "E:\TA Projects\EOD Charting Platform\target" --lib native_scanner:: --offline --locked -- --test-threads=1` — **PASS** (`163 passed; 0 failed; 0 ignored`, `21.98s`)
- `npm.cmd run typecheck:renderer` — **PASS**
- Focused Vitest (`acp07NewPatternFamilies.test.ts`, `nativeChartPatterns50ParityNSR3.test.ts`, `ScannerChartRouting.test.ts`, `ScannerOverlayGeometry.test.ts`) — **PASS** (4 files, 36/36 tests)
- `npm.cmd run test` — **PASS** (323 passed | 1 skipped files, 2,422 passed | 1 skipped tests)
- `npm.cmd run build:renderer` — **PASS** (`6.20s`)
- `git diff --check` — **PASS**
