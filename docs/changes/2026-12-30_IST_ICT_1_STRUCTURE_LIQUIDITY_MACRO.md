# Phase ICT-1 — Structure, Liquidity & Macro Suite — 30 December 2026 IST

- **Branch / worktree:** `feat/ict-1-structure-liquidity-macro` (`C:\Users\dharm\.gemini\antigravity\worktrees\EOD Charting Platform\implement_ict_indicators`, branched from `feat/ict-0b-zone-renderer-core @ e11ef94f`). Uncommitted.
- **Backup:** `backups/pre_opencode_changes_20261230_125349_ict_1_structure_liquidity_macro`.
- **Scope:** Phase ICT-1 only — 15 ICT concepts delivered as 13 causal `ICT_*` chart overlays and 18 Backtester-only `ict_*` AST functions with bar-by-bar TS <-> Rust parity (`<= 1e-9`). Zero Phase ICT-2 indicators (`ICT_FVG`, `ICT_IFVG`, `ICT_BPR`, `ICT_ORDER_BLOCK`, etc.) started.

## Changes
- **Chart indicators (`src/indicators/ict/`):**
  - `market-structure.ts`: `computeMarketStructureSeries`, `computeCisdSeries`, and builders `ICT_MARKET_STRUCTURE`, `ICT_BOS`, `ICT_CHOCH`, `ICT_MSS`, `ICT_CISD`, `ICT_DISPLACEMENT`.
  - `liquidity.ts`: `computeLiquiditySeries` (bounded 32-pool FIFO per side) and builders `ICT_LIQUIDITY`, `ICT_LIQUIDITY_SWEEP`, `ICT_LIQUIDITY_RUN`.
  - `range-pricing.ts`: `computePremiumDiscountSeries`, `computeIpdaSeries`, `computeDailyBiasSeries`, `computeDolSeries`, and builders `ICT_PREMIUM_DISCOUNT` (causal archived Premium/Discount `RenderableZone` boxes), `ICT_IPDA`, `ICT_DAILY_BIAS`, `ICT_DOL`.
- **Types, catalog, registry & UI dialogs:**
  - `src/engine/types.ts`: added 13 `ICT_*` `ChartIndicator` variants (legacy `ORDER_BLOCKS` / `FVG` untouched).
  - `src/indicators/catalog.ts`: mapped all 13 kinds to `smart_money_patterns`, added catalog entries and display labels.
  - `src/indicators/registry.ts`: registered all 13 builders in `INDICATOR_REGISTRY`.
  - `src/components/IndicatorSettingsDialog.tsx` & `src/components/IndicatorPickerDialog.tsx`: added input/style schemas and summary strings.
- **Backtester AST & Rust mirror:**
  - `src/platform/nativeScanContract.ts`, `src/features/scanner/nativeScanAst.ts`, `src/features/backtester/strategyFormula.ts`: wired all 18 `ict_*` functions (`ict_ms_bias`, `ict_bos`, `ict_choch`, `ict_mss`, `ict_cisd`, `ict_disp`, `ict_bsl`, `ict_ssl`, `ict_eqh_level`, `ict_eql_level`, `ict_sweep`, `ict_liq_run`, `ict_eq`, `ict_pd_zone`, `ict_ipda_high`, `ict_ipda_low`, `ict_daily_bias`, `ict_dol`) gated behind `allowBacktesterExt: true`, with strict parameter bounds and matching `BACKTEST_FORMULA_CHIPS`.
  - `src-tauri-shell/src/native_scanner/ast/ict_ext.rs` & `src-tauri-shell/src/native_scanner/ast.rs`: exact Rust mirror of all 18 functions using `ict_core`, strict bounds & unknown-key rejection, `minimum_bars_for_expression` arms, and `parse_native_scan_request_v1` isolation tests.
  - `src-tauri-shell/src/native_scanner/ast/ict_core.rs`: removed `deny_unknown_fields` on test-only `FixtureSuite` so later phases can append fields to the shared JSON fixture cleanly.
- **Tests & fixture:**
  - `src/features/scanner/__tests__/backtesterIndicatorParity.test.ts` & `src/features/scanner/fixtures/backtesterIctParityFixtures.v1.json`: extended both `daily` and `intraday5m` suites with `phase1Cases` (all 18 functions) plus Scanner refusal and OOB parameter tests.
  - `src/indicators/ict/__tests__/ictPhase1.test.ts`: verified all 13 overlays on daily & 5m bars, `ICT_CISD`, `ICT_DAILY_BIAS`, `ICT_PREMIUM_DISCOUNT`, `ICT_DOL`, and `formulaExpression()` composition.
- **Inventory:** updated `FILE_INVENTORY.md`.

## Verification
All commands run serially (TS via `node_modules` junction; Rust via shared `CARGO_TARGET_DIR = "E:\TA Projects\EOD Charting Platform\target"`):
- `GENERATE_BACKTESTER_FIXTURES=1 vitest run backtesterIndicatorParity.test.ts` — **PASS** (`4 passed`)
- `vitest run backtesterIndicatorParity.test.ts` — **PASS** (`4 passed`)
- `vitest run src/indicators/__tests__/prefixStability.test.ts` — **PASS** (`265 passed`; zero new `CHANGES_PAST_VALUES` entries)
- `vitest run src/indicators/__tests__/indicatorCatalogSubcategories.test.ts` — **PASS** (`3 passed`)
- `vitest run src/indicators/ict/__tests__/` — **PASS** (`2 files, 11 passed`)
- `vitest run src/features/backtester/__tests__/` — **PASS** (`7 files, 95 passed`)
- `npx --no-install tsc --noEmit` — **PASS** (exit 0)
- `npm run build:renderer` — **PASS** (Vite built in 8.13s, exit 0)
- `rustfmt --edition 2021 --check ast.rs ict_core.rs ict_ext.rs` — **PASS** (exit 0)
- `cargo test --manifest-path src-tauri-shell/Cargo.toml --lib -j 1 ict_core -- --nocapture` — **PASS** (`2 passed`, `195.74s` compile+run)
- `cargo test --manifest-path src-tauri-shell/Cargo.toml --lib -j 1 ict_ext -- --nocapture` — **PASS** (`3 passed`, `1.55s`; 18/18 daily & 5m parity `<= 1e-9`, prefix-cut invariance, Scanner refusal, OOB rejection)
- `cargo test --manifest-path src-tauri-shell/Cargo.toml --lib -j 1 native_scanner::ast::tests:: -- --nocapture` — **PASS** (`22 passed`, `1.35s`)

## Risks / Notes
- `ICT_PREMIUM_DISCOUNT` keeps closed historical boxes in `overlay.zones` (2 active boxes at a time; viewport-culled by `drawOverlayZones`) so prefix-stability checks never observe retroactive zone eviction.
- Legacy `ORDER_BLOCKS`/`FVG`, Scanner `allow_backtester_ext = false`, `BacktestRequestV1` v1, and all Backtester safety rules remain untouched.
- A manual Windows portable EXE rebuild is needed to see the 13 new ICT indicators and 18 formulas inside the packaged desktop app.

## Next Phase Readiness
- **Phase ICT-2 (PD Arrays, Imbalances & Reference Blocks — 10 concepts):** Ready to start on a new branch once Phase ICT-1 is reviewed/committed. Not started.
