# Phase ICT-3 — 7 Flagship Execution Models & Starter Strategies — 30 December 2026 IST

- **Branch / worktree:** `feat/ict-3-flagship-models` (`C:\Users\dharm\.gemini\antigravity\worktrees\EOD Charting Platform\implement_ict_indicators`, branched from `feat/ict-2-pd-arrays-blocks @ 5e4488fb`). Uncommitted.
- **Backup:** `backups/pre_opencode_changes_20261230_151834_ict_3_flagship_models`.
- **Scope:** Phase ICT-3 only — concepts #28–#34 delivered as 7 causal `ICT_*` execution-model overlays, 7 Backtester-only `ict_*` AST functions with TS <-> Rust parity (`<= 1e-9`), and 7 curated Backtester starter templates. Zero Phase ICT-4 work started.

## Changes
- **Causal model modules (`src/indicators/ict/models/`):**
  - `ict-2022.ts` (`ICT_MODEL_2022`): Sweep -> opposing displacement MSS/shift (`<= 12` bars) -> fresh 3-bar FVG -> first Discount/Premium retest (`<= 20` bars) with CE midline and dashed BSL/SSL target lines.
  - `turtle-soup.ts` (`ICT_TURTLE_SOUP`): Sweep of rolling `lookback`-bar extreme and reclaim inside within `maxBars`, with dashed prior high/low lines.
  - `power-of-three.ts` (`ICT_POWER_OF_THREE`): Session-grouped Accumulation box -> Manipulation stop-sweep -> Distribution reclaim using `dayKey` / date runs (handles NSE/MCX/global market-clock days without `EvalBar` churn; skips `olderBarsNotLoaded: true` leading day) plus daily tight-range (`<= 3 * ATR(14)`) fallback.
  - `ote.ts` (`ICT_OTE`): Displacement BOS/CHoCH leg -> `[fibLow, fibHigh]` (default `62%–79%`) shaded zone with dashed `70.5%` sweet-spot midline -> pullback trigger aligned with FVG/OB/confirming close.
  - `unicorn.ts` (`ICT_UNICORN`): Geometric overlap between active Breaker Block and active same-direction FVG (within `20` bars), replayed strictly by causal `startIndex` so final archived state never leaks backward.
  - `mmxm.ts` (`ICT_MMBM`, `ICT_MMSM`): Closed synthetic HTF (`htfMult`-bar) bucket Discount/Premium arrival -> Smart Money Reversal (MSS/CISD/Sweep+break) -> FVG/OB retest with dashed HTF Equilibrium line.
- **Types, catalog, registry & UI dialogs:**
  - `src/engine/types.ts`, `src/indicators/{catalog,registry}.ts`, `src/components/{IndicatorSettingsDialog,IndicatorPickerDialog}.tsx`: registered all 7 overlays under `smart_money_patterns` (legacy `ORDER_BLOCKS`/`FVG` untouched).
- **Backtester AST, Rust mirror & Starter Templates:**
  - `src/platform/nativeScanContract.ts`, `src/features/scanner/nativeScanAst.ts`, `src/features/backtester/strategyFormula.ts`: wired all 7 functions (`ict_2022_signal`, `ict_turtle_soup`, `ict_po3_signal`, `ict_ote_signal`, `ict_unicorn_signal`, `ict_mmbm_signal`, `ict_mmsm_signal`) behind `allowBacktesterExt: true` with strict bounds (including `fibLow < fibHigh`), `minimumBarsForExpression`, and matching `BACKTEST_FORMULA_CHIPS`.
  - `src/features/backtester/strategyRequest.ts`: appended 7 starter templates (`ict-model-2022`, `ict-turtle-soup-model`, `ict-power-of-three`, `ict-ote-pullback`, `ict-unicorn-model`, `ict-mmbm`, `ict-mmsm`). `ict-mmsm` preserves the F6 daily NSE/BSE cash-shorting guardrail (`side: 'short'`, `allowDailyCashShort: false`).
  - `src-tauri-shell/src/native_scanner/ast/ict_ext.rs` & `src-tauri-shell/src/native_scanner/ast.rs`: extended `MarketStructureResult` (`swing_high`/`swing_low`), `ImbalanceSuiteResult` (`fvg_zones`), and `BlockSuiteResult` (`breaker_zones`), mirrored all 7 evaluators 1:1, added `reject_unknown_keys` + bounds (`fib_low >= fib_high` rejected), and added `phase3Cases` parity, Scanner refusal, and OOB unit tests.
- **Tests & fixture:**
  - `src/features/backtester/__tests__/strategyRequest.test.ts`: verified all 7 ICT-3 templates compile; verified `ict-mmsm` is refused daily on NSE (`rules.allowDailyCashShort`) and accepted intraday (`5m`, `squareOffMinute: 915`).
  - `src/features/scanner/__tests__/backtesterIndicatorParity.test.ts` & `src/features/scanner/fixtures/backtesterIctParityFixtures.v1.json`: added `phase3Cases` (7 functions on daily & 5m) and Scanner refusal / OOB checks across all 37 ICT functions.
  - `src/indicators/ict/__tests__/ictPhase3.test.ts`: verified all 7 overlays on daily & 5m bars, `ICT_OTE` 70.5% midline, Turtle Soup expiry, NSE/MCX/incomplete/daily PO3, deterministic model checks, and formula composition.
- **Inventory & docs:** updated `FILE_INVENTORY.md` and the 5 root control docs.

## Verification
All commands run serially (`npx --no-install` via `node_modules` junction; Rust via shared `CARGO_TARGET_DIR = "E:\TA Projects\EOD Charting Platform\target"`):
- `GENERATE_BACKTESTER_FIXTURES=1 vitest run backtesterIndicatorParity.test.ts` — **PASS** (`4/4`)
- `vitest run backtesterIndicatorParity.test.ts` — **PASS** (`4/4`)
- `vitest run src/indicators/__tests__/prefixStability.test.ts` — **PASS** (`297/297`; zero new `CHANGES_PAST_VALUES` entries)
- `vitest run src/indicators/__tests__/indicatorCatalogSubcategories.test.ts` — **PASS** (`3/3`)
- `vitest run src/indicators/ict/__tests__/` — **PASS** (`4 files, 25/25`)
- `vitest run src/features/backtester/__tests__/` — **PASS** (`7 files, 95/95`)
- `npx --no-install tsc --noEmit` — **PASS** (exit 0)
- `npm run build:renderer` — **PASS** (Vite built in `8.51s`, exit 0)
- `rustfmt --edition 2021 --check ast.rs ict_ext.rs` — **PASS** (exit 0)
- `cargo test --manifest-path src-tauri-shell/Cargo.toml --lib -j 1 -- ict_ext ict_core native_scanner::ast::tests:: --nocapture` — **PASS** (`31 passed, 0 failed`, `3m 26s` single compile, `0.15s` run; `ict_ext` 7/7 including Phase 1 18/18, Phase 2 12/12, Phase 3 7/7 daily & 5m parity `<= 1e-9`, Scanner refusal for all 37 ICT nodes, OOB/`fibLow >= fibHigh` rejection; `ict_core` 2/2; `native_scanner::ast::tests::` 22/22)

## Risks / Notes
- Legacy `ORDER_BLOCKS`/`FVG`, `ChartEngine.ts` `axisWidthChange` deferral, `EvalBar`, Scanner `allow_backtester_ext = false`, `BacktestRequestV1` v1, and F6 daily cash-shorting guardrail remain untouched.
- Note: `docs/changes/2026-12-30_IST_ICT_0A_STARTER_TEMPLATES.md` resides on `feat/ict-0a-starter-templates` until merged (referenced as plain text).
- A manual Windows portable EXE rebuild is needed to inspect all ICT overlays, models, and starter templates in the packaged app.

## Next Phase Readiness
- **Phase ICT-4 (Multi-Symbol SMT Divergence — Concept #35) + Concept #1 (`Intro`) docs:** Ready to start on a new branch once Phase ICT-3 is reviewed/committed. Not started.
