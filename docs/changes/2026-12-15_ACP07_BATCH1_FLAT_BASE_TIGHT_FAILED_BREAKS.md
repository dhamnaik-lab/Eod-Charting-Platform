# ACP-07 Batch 1: Flat Base, Tight Consolidation, Failed Breakout & Failed Breakdown (15 December 2026 IST)

- **Working tree:** `.claude\worktrees\new-session-52fbd1`, on `fix/scanner-target-symbols-and-ui-polish` (base `main @ 14831ad`). Uncommitted at the time of writing, and sharing the tree with the uncommitted scanner target-symbol / UI polish fix. `ast.rs`, `nativeScanContract.ts` and `nativeScannerParityNS01.test.ts` carry both changes.
- **Scope:** 4 strictly causal chart patterns across TypeScript and the Rust `native_scanner`, with overlay geometry, a TypeScript developing stage, and a shared TypeScript -> Rust parity fixture. Native pattern ids `101 -> 105` (61 chart + 44 candlestick); built-in native rules `116 -> 120`, exactly `MAX_RULES = 120`, which is unchanged. **No rule slots remain.**
- **Not touched:** `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `ChartCanvas.tsx`, `Cargo.toml`, `Cargo.lock`, `build-info.json`.
- **Pre-edit backups (inside the worktree):**
  - `backups/pre_opencode_changes_20261215_185439_acp07_batch1`
  - `backups/pre_opencode_changes_20261215_190455_acp07_batch1_count_tests`
  - `backups/pre_opencode_changes_20261215_190713_acp07_batch1_ts_count_tests`

## Detection rules (owner-confirmed 15 December 2026, including the tightest-window choice for Tight Consolidation)

All rules read only bars up to and including the latest bar, and confirmation is always tested on the latest bar.

### `chart_flat_base` — bullish, continuation, `minBars: 46`
- Base window: the 25-65 bars before the latest bar; the longest qualifying length wins.
- Prior uptrend: close gain `>= 15%` over the 20 bars ending at the base's first bar.
- Depth: `(baseHigh - baseLow) / baseHigh <= 15%`.
- Flatness: mean close of the last third within `+/-5%` of the first third.
- Resistance: `>= 2` highs within `2.5%` of `baseHigh`.
- Confirmed: latest close `> baseHigh` and `> open`.
- Developing: latest close inside the base and within 15% below `baseHigh`.
- Overlay: base zone, resistance and support lines, target `baseHigh + base height`.

### `chart_tight_consolidation` — bullish, continuation, `minBars: 30`
- Window: the 8-20 bars before the latest bar; the tightest qualifying window (smallest range width) wins, and on equal width the longer window is kept.
- Prior trend: close gain `>= 5%` over the 20 bars before the window.
- Range `<= 8%` of the high; closes within `5%`.
- Mean true range of the window's second half `<= 0.75x` the first half.
- Mean true range of the window `<= 0.70x` that of the 20 bars before it.
- Confirmed: latest close `> window high` and `> open`.
- Developing: latest close inside the window and `>= 97%` of the window high.
- Overlay: one zone, resistance line, target `high + max(window height, 2 x prior mean true range)`.

### `chart_failed_breakout` (Bull Trap) — bearish, reversal, `minBars: 25`
- Prior range: 15-20 bars before the breakout bar, width `<= 20%`, `>= 2` highs within `2.5%` of resistance.
- Breakout bar: 1-5 bars before the latest bar; prior close `<= resistance`, its close `> resistance x 1.005`. An intraday poke without a closing break does not count.
- Not already failed: no close between breakout and latest below `resistance x 0.99`.
- Confirmed: latest close `< resistance x 0.99`, `< open`, in the lower half of its own range, and `> range low`.
- Developing: break is live and the latest close is between resistance and `resistance x 1.01`.
- Overlay: range zone, level line, `BO` / `TRAP` markers, target at the range low, stop at the trap high.

### `chart_failed_breakdown` (Bear Trap) — bullish, reversal, `minBars: 25`
- Exact mirror: support is the range low with `>= 2` low touches, breakdown close `< support x 0.995`, reclaim close `> support x 1.01` on a bullish bar closing in its upper half and below the range high.
- Overlay: `BD` / `TRAP` markers, target at the range high, stop at the trap low.

## What changed

- **TypeScript detection:** `setups.ts` (`latestFlatBaseSetup`, `latestTightConsolidationSetup`, `latestFailedBreakSetup`), `geometry.ts` (3 builders), `handlers/complexBases.ts` (4 handlers), `definitions.ts` (4 definitions), `developingPatterns.ts` (4 developing cases).
- **Native registration:** `nativeScanContract.ts` (ids and names), `nativeScanAst.ts` (minimum bars).
- **Rust mirror:** `chart_patterns.rs` (specs, dispatch arms, setups, geometry), `ast.rs` and `patterns.rs` (`105` ids). Rust evaluates the confirmed form only, matching the earlier ACP-07 patterns; the developing stage stays TypeScript-only.
- **Parity:** new `acp07Batch1FixtureGenerator.ts` writes `fixtures/nativeChartPatternsAcp07Batch1ParityFixtures.v1.json` (4 patterns x positive / negative / below-minimum-bars). Vitest checks the committed file equals live evaluation; the Rust test `acp07_batch1_flat_base_tight_consolidation_and_failed_breaks_match_typescript_parity` replays it through `execute_scan` and compares values, reasons, levels, pivots and geometry field by field. Regenerate with `GENERATE_ACP07_BATCH1_FIXTURES=1`.
- **Count assertions updated** (`57 -> 61`, `101 -> 105`, `116 -> 120`) in `ipc.rs`, `parity.rs`, `tests.rs` and six existing Vitest files. The four new ids are excluded from the NS-R3 bundle, which stays at 54 patterns / 156 scenarios.

## Known limitations

- **No rule headroom.** Any further built-in pattern needs `MAX_RULES` raised or a rule retired.
- **Not in Ready-Made Screens.** `patternScannerPresets.ts` is unchanged.
- **No visual check.** Overlay geometry is covered by parity and unit tests only; seeing it on a chart needs a portable rebuild.

## Verification

- `rustfmt --edition 2021 --check` on `ast.rs`, `patterns.rs`, `chart_patterns.rs`, `parity.rs`, `ipc.rs`, `tests.rs` — **PASS**
- `cargo test --offline --locked --manifest-path src-tauri-shell\Cargo.toml --target-dir "E:\TA Projects\EOD Charting Platform\target" --lib native_scanner:: -- --test-threads=1` — **PASS** (`170 passed; 0 failed`). Run directly because `Invoke-EOD-SharedCargo.ps1` rejects a worktree root; the flags match the wrapper's and the shared primary `target` was used with owner approval.
- `npm.cmd run typecheck:renderer` — **PASS**
- `npx vitest run` (full suite) — **PASS** (332 passed | 1 skipped files; 2,513 passed | 1 skipped tests)
- `npm.cmd run build:renderer` — **PASS**
- `git diff --check` — **PASS**
