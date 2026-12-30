# Phase ICT-2 — PD Arrays, Imbalances & Reference Blocks — 30 December 2026 IST

- **Branch / worktree:** `feat/ict-2-pd-arrays-blocks` (`C:\Users\dharm\.gemini\antigravity\worktrees\EOD Charting Platform\implement_ict_indicators`, branched from `feat/ict-1-structure-liquidity-macro @ 084f92ac`). Uncommitted.
- **Backup:** `backups/pre_opencode_changes_20261230_145418_ict_2_pd_arrays_blocks`.
- **Scope:** Phase ICT-2 only — 10 ICT concepts (concepts #18–#27) delivered as 9 causal `ICT_*` chart overlays (with Consequent Encroachment 50% dashed midline built into `ICT_FVG`) and 12 Backtester-only `ict_*` AST functions with bar-by-bar TS <-> Rust parity (`<= 1e-9`). Zero Phase ICT-3 or ICT-4 work started.

## Changes
- **Chart indicators (`src/indicators/ict/`):**
  - `imbalances.ts`: `computeImbalanceSuite`, `computeVolumeImbalanceSeries`, `computeLiquidityVoidSeries`, and builders `ICT_FVG` (causal 3-bar gap with dashed 50% CE midline + active CE line series; legacy `FVG` untouched), `ICT_IFVG` (inversion on full close-through via cloned `unbrokenFvgs` buffer), `ICT_BPR` (active opposite-direction FVG overlap within `maxAgeBars`), `ICT_VOLUME_IMBALANCE` (body gap with overlapping wicks), `ICT_LIQUIDITY_VOID` (consecutive ATR impulse streak emitted strictly on confirmation bar `i`).
  - `blocks.ts`: `computeBlockSuite`, `computeRejectionBlockSeries`, and builders `ICT_ORDER_BLOCK` (last opposing candle within prior 20 bars emitted on displacement BOS/CHoCH confirmation bar `i`; legacy `ORDER_BLOCKS` untouched), `ICT_BREAKER_BLOCK` (failed OB closed through with displacement after a confirmed liquidity sweep), `ICT_MITIGATION_BLOCK` (failed OB closed through with displacement without a prior sweep), `ICT_REJECTION_BLOCK` (body-edge to wick-tip zone on confirmed swings with `wick >= wickRatio * body` emitted at `confirmIndex = i`).
  - All active buffers stay capped at `32` per `(zoneType, direction)` side; evicted zones are archived with `state: 'active'` so `prefixStability.test.ts` never observes retroactive removal or state mutation.
- **Types, catalog, registry & UI dialogs:**
  - `src/engine/types.ts`: added 9 Phase ICT-2 `ChartIndicator` variants.
  - `src/indicators/catalog.ts`: mapped all 9 kinds to `smart_money_patterns`, added catalog entries & compact labels (legacy `order_blocks` / `fvg` untouched).
  - `src/indicators/registry.ts`: registered all 9 builders in `INDICATOR_REGISTRY`.
  - `src/components/IndicatorSettingsDialog.tsx` & `src/components/IndicatorPickerDialog.tsx`: added input/style schemas (using `numberField` / `colorField`) and summary strings.
- **Backtester AST & Rust mirror:**
  - `src/platform/nativeScanContract.ts`, `src/features/scanner/nativeScanAst.ts`, `src/features/backtester/strategyFormula.ts`: wired all 12 Backtester-only `ict_*` functions (`ict_fvg_dir`, `ict_fvg_retest`, `ict_fvg_ce`, `ict_ifvg`, `ict_bpr`, `ict_bpr_retest`, `ict_vol_imb`, `ict_liq_void`, `ict_ob_retest`, `ict_breaker_retest`, `ict_mitigation_retest`, `ict_rejection_retest`) gated behind `allowBacktesterExt: true`, with strict bounds, `minimumBarsForExpression` arms, and matching `BACKTEST_FORMULA_CHIPS`.
  - `src-tauri-shell/src/native_scanner/ast/ict_ext.rs` & `src-tauri-shell/src/native_scanner/ast.rs`: exact Rust mirror reusing `ict_core`, `reject_unknown_keys`, bounds validation, `minimum_bars_for_expression`, plus Phase ICT-2 parity, Scanner refusal, and OOB/unknown-key unit tests.
- **Tests & fixture:**
  - `src/features/scanner/__tests__/backtesterIndicatorParity.test.ts` & `src/features/scanner/fixtures/backtesterIctParityFixtures.v1.json`: added `phase2Cases` (12 functions on both `daily` and `intraday5m`), Scanner refusal for all 30 ICT-1/ICT-2 functions, and OOB parameter checks.
  - `src/indicators/ict/__tests__/ictPhase2.test.ts`: verified all 9 overlays on daily & 5m bars, `ICT_FVG` CE midlines, `IFVG` inversion, `BPR` overlap + retest, `Volume Imbalance`, `Liquidity Void`, `OB`/`Breaker`/`Mitigation`, `Rejection Block`, and `formulaExpression()` composition.
- **Inventory & docs:** updated `FILE_INVENTORY.md` and the 5 root control docs (`HANDOFF.md`, `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md`, `PROJECT_STATE_EOD_CHARTING_PLATFORM.md`, `ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md`, `FEATURE_STATUS_MATRIX_EOD_CHARTING_PLATFORM.md`).

## Verification
All commands run serially (TS via `node_modules` junction with `npx --no-install`; Rust via shared `CARGO_TARGET_DIR = "E:\TA Projects\EOD Charting Platform\target"`):
- `GENERATE_BACKTESTER_FIXTURES=1 vitest run backtesterIndicatorParity.test.ts` — **PASS** (`4 passed`)
- `vitest run backtesterIndicatorParity.test.ts` — **PASS** (`4 passed`)
- `vitest run src/indicators/__tests__/prefixStability.test.ts` — **PASS** (`283 passed`; zero new `CHANGES_PAST_VALUES` entries)
- `vitest run src/indicators/__tests__/indicatorCatalogSubcategories.test.ts` — **PASS** (`3 passed`)
- `vitest run src/indicators/ict/__tests__/` — **PASS** (`3 files, 19 passed`)
- `vitest run src/features/backtester/__tests__/` — **PASS** (`7 files, 95 passed`)
- `npx --no-install tsc --noEmit` — **PASS** (exit 0)
- `npm run build:renderer` — **PASS** (Vite built in `8.21s`, exit 0)
- `rustfmt --edition 2021 --check src-tauri-shell/src/native_scanner/ast.rs src-tauri-shell/src/native_scanner/ast/ict_ext.rs` — **PASS** (exit 0; formatted 3 line-wrap hunks beforehand)
- `cargo test --manifest-path src-tauri-shell/Cargo.toml --lib -j 1 ict_ext -- --nocapture` — **PASS** (`5 passed`, `3m 33s` compile, `0.14s` run; Phase 1 18/18 & Phase 2 12/12 daily & 5m parity `<= 1e-9`, prefix-cut invariance, Scanner refusal, OOB rejection)
- `cargo test --manifest-path src-tauri-shell/Cargo.toml --lib -j 1 ict_core -- --nocapture` — **PASS** (`2 passed`, `3m 41s` compile, `0.02s` run)
- `cargo test --manifest-path src-tauri-shell/Cargo.toml --lib -j 1 native_scanner::ast::tests:: -- --nocapture` — **PASS** (`22 passed`, `1.41s` build, `0.04s` run)

## Risks / Notes
- Legacy `ORDER_BLOCKS`/`FVG`, `ChartEngine.ts` `axisWidthChange` deferral, Scanner `allow_backtester_ext = false`, `BacktestRequestV1` v1, and all Backtester safety rules remain untouched.
- Note: `docs/changes/2026-12-30_IST_ICT_0A_STARTER_TEMPLATES.md` resides on `feat/ict-0a-starter-templates` until merged (referenced as plain text).
- A manual Windows portable EXE rebuild is required to inspect the new ICT overlays and Backtester functions in the packaged app.

## Next Phase Readiness
- **Phase ICT-3 (7 Flagship Execution Models & Starter Strategies):** Ready to start on a new branch once Phase ICT-2 is reviewed/committed. Not started.
