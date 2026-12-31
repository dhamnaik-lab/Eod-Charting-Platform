# Phase ICT-4 — Multi-Symbol SMT Divergence (Concept #35) — 30 December 2026 IST

- **Branch / worktree:** `feat/ict-4-smt-divergence` (`C:\Users\dharm\.gemini\antigravity\worktrees\EOD Charting Platform\implement_ict_indicators`, branched from `feat/ict-3-flagship-models @ 09b2bff3`). Uncommitted.
- **Backups (`backups/`):** `pre_opencode_changes_20261230_161027_ict_4_smt_divergence`, `pre_opencode_changes_20261230_161042_ict_4_smt_divergence_tests`.
- **Scope:** Phase ICT-4 only — Concept #35 (`ICT_SMT_DIVERGENCE`, `ict_smt_div(leftLen, rightLen)`, optional `BacktestRequestV1.secondarySymbol`). Zero `ChartCanvas.tsx`, `ict_core.rs`, or `simulator.rs` modifications; zero Concept #1 (`Intro`) docs yet.

## Changes
- **Causal SMT divergence indicator (`src/indicators/ict/smt-divergence.ts`):**
  - `alignPeerBarsStrict`: strict exact alignment by normalized calendar date (daily/HTF) or `timestamp` (intraday) with **zero forward-fill**.
  - `computeSmtDivergenceSeries`: compares consecutive confirmed primary swing highs/lows against strictly aligned peer bars at `prevPivotIndex` and `pivotIndex`, emitting strictly at `confirmIndex` (fail-closed if peer is missing at `prevPivotIndex`, `pivotIndex`, or `confirmIndex`). Bearish SMT (`-1`) when strictly one makes HH and the other `<=`; bullish SMT (`+1`) when strictly one makes LL and the other `>=`; same-bar tie-break `close >= open ? 1 : -1`.
  - `resolveComparePeerBars`: case-insensitive match on `EXCHANGE:SYMBOL` or symbol segment when `compareSymbol` is specified (never silently substitutes another symbol); blank defaults to first non-empty compare overlay.
  - `buildICT_SMT_DIVERGENCE`: emits non-repainting `smt_level` circle series and `SMT+`/`SMT-` markers strictly at `confirmIndex`, returning `null` when no matching peer bars exist.
- **Chart stack wiring (no `ChartCanvas.tsx` edits):**
  - `src/indicators/base.ts`: optional `compareSeriesMap?: Map<string, OHLCBar[]>` on `IndicatorSources` + `buildCompareSeriesMap` helper (single-symbol callers remain backward-compatible).
  - `src/indicators/registry.ts`: registered `ICT_SMT_DIVERGENCE`, added optional `compareSeriesMap` param to `getIndicatorCacheBucket` / `buildRenderableIndicators`, added full-series FNV-1a `getCompareSeriesMapSignature` hash so mid-series peer mutations immediately invalidate cache on identical `bars` references, and emits graceful `'unavailable'` diagnostic when peer bars are missing or unmatched (intraday compare overlays hold daily history only and therefore emit `'unavailable'` safely rather than throwing or forward-filling).
  - `src/engine/ChartEngine.ts`: invalidated `indicatorBundles` in `setCompareOverlays` and passed `buildCompareSeriesMap(this.compareOverlays)` in `getIndicatorBundle` (`axisWidthChange` deferral untouched).
  - `src/components/ChartPriceLegendOverlay.tsx`: passed `buildCompareSeriesMap(compareOverlays)` into both `buildRenderableIndicators` calls so legend diagnostics match the canvas.
  - `src/engine/types.ts`, `src/indicators/catalog.ts`, `src/components/IndicatorSettingsDialog.tsx` (added typed `'text'` field kind + `TextField` for optional `compareSymbol`), `src/components/IndicatorPickerDialog.tsx`: registered `ICT_SMT_DIVERGENCE` under `smart_money_patterns` (legacy `ORDER_BLOCKS`/`FVG` untouched).
- **TS AST, contract & formula wiring:**
  - `src/platform/nativeScanContract.ts`, `src/features/scanner/nativeScanAst.ts`, `src/features/backtester/strategyFormula.ts`: wired `ict_smt_div(leftLen, rightLen)` strictly behind `allowBacktesterExt`, bounds `[1, 50]`, `minimumBarsForExpression`, and formula chip.
  - `src/platform/backtesterContract.ts`, `src/features/backtester/strategyRequest.ts`: added optional `secondarySymbol?: BacktestTarget` on `BacktestRequest` (kept `version: 1`) and `secondaryExchange?`/`secondarySymbol?` on `BacktestRunInput` with partial-input refusal.
- **Rust AST, causal mirror & Backtester `secondarySymbol`:**
  - `src-tauri-shell/src/native_scanner/ast.rs`: added `ChartIndicatorV1::IctSmtDiv { left_len, right_len }`, `reject_unknown_keys`, bounds `1..=50`, `contains_smt_divergence`, and `evaluate_expression_with_secondary` (existing `evaluate_expression` preserved via `None`).
  - `src-tauri-shell/src/native_scanner/ast/ict_ext.rs`: added 1:1 `smt_divergence_series` mirror (`align_peer_daily` test helper), `phase4Cases` parity tests (with `+1`/`-1` non-triviality assertion, missing peer bars, and prefix cuts), Scanner refusal test, and OOB/unknown-key cases.
  - `src-tauri-shell/src/backtester/{contract,admission,job,run,intraday,flags,export}.rs`: added optional `secondary_symbol: Option<TargetV1>` (`version: 1`), extracted shared `admit_target_field`, refused `ict_smt_div` without `secondarySymbol` (`missing-secondary-symbol`) and inside `filters.regime.expression` (`smt-not-allowed-in-regime`), passed empty `Some(&[])` probe slice during `admit_expression` type check, added `SecondaryBars` / `load_secondary_bars` reusing `RegimeFilterV1`'s daily/intraday loaders, aligned strictly by `date`/`start_us` with zero forward-fill, and kept `run_symbol` / `run_symbol_with_regime` / `flags_for` signatures and F6 daily cash-short guard intact.
- **Tests & parity fixture:**
  - `src/features/scanner/fixtures/backtesterIctParityFixtures.v1.json` & `src/features/scanner/__tests__/backtesterIndicatorParity.test.ts`: stored `peerBars`, `primaryTimestamps`, `peerTimestamps`, and `phase4Cases` (`ict_smt_div(5, 2)`, `ict_smt_div(3, 1)`) inside `FixtureSuite` (`daily` & `intraday5m`) so `ict_core.rs` stays untouched (`Fixture` keeps `deny_unknown_fields`). Added dropped peer bars (every 17th daily / 19th intraday5m), Scanner refusal across all 38 ICT functions, and OOB checks.
  - `src/indicators/ict/__tests__/ictPhase4.test.ts` (new): bearish/bullish SMT both lead/lag cases, zero forward-fill drop tests (`prevPivot`, `pivot`, `confirmIndex`), outside-bar tie-break, missing peer diagnostic, explicit `compareSymbol` matching/mismatch, and same-`bars`-ref mid-series cache invalidation.
  - `src/indicators/__tests__/prefixStability.test.ts`: tested `ICT_SMT_DIVERGENCE` with causal sliced paired `compareSeriesMap` on both daily and 5m bars (zero `CHANGES_PAST_VALUES` additions) plus no-compare `'unavailable'` diagnostic check.
  - `src/features/backtester/__tests__/strategyRequest.test.ts`: `secondarySymbol` emission, partial-input refusal, `ict_smt_div` formula check, and F6 daily NSE short refusal.
  - `src-tauri-shell/src/backtester/tests/{admission,run,intraday}.rs`: `ict_smt_div` admission refusals & acceptance, daily `run_symbols` divergence trade + missing-date skip, intraday `5m` `start_us` alignment + missing-timestamp skip (`targetPct: 2.0`, asserting `closed_trades == 1` full vs `0` + `open_at_end == 0` gapped).

## Verification (All PASS, Serial)
- `GENERATE_BACKTESTER_FIXTURES=1 npx --no-install vitest run src/features/scanner/__tests__/backtesterIndicatorParity.test.ts` — **PASS** (`4/4`)
- `npx --no-install vitest run src/features/scanner/__tests__/backtesterIndicatorParity.test.ts` — **PASS** (`4/4`)
- `npx --no-install vitest run src/indicators/__tests__/prefixStability.test.ts` — **PASS** (`300/300`; zero `CHANGES_PAST_VALUES` additions)
- `npx --no-install vitest run src/indicators/__tests__/indicatorCatalogSubcategories.test.ts` — **PASS** (`3/3`)
- `npx --no-install vitest run src/indicators/ict/__tests__/` — **PASS** (`5 files, 30/30`)
- `npx --no-install vitest run src/features/backtester/__tests__/` — **PASS** (`7 files, 96/96`)
- `npx --no-install tsc --noEmit` — **PASS** (exit 0)
- `npm run build:renderer` — **PASS** (Vite built in `8.30s`, exit 0)
- `rustfmt --edition 2021 --check` (all 12 changed `.rs` files) — **PASS** (exit 0)
- Combined `cargo test --manifest-path src-tauri-shell/Cargo.toml --lib -j 1 -- ict_ext ict_core native_scanner::ast::tests:: backtester:: --nocapture` (shared `target`) — **PASS** (`169 passed; 0 failed; 2 ignored`; `3m 22s` compile, `9.97s` run; includes `ict_ext` 9/9 with all 38 ICT functions daily & 5m parity `<= 1e-9` + Scanner refusal + OOB/unknown-key rejection, `ict_core` 2/2, `native_scanner::ast::tests::` 22/22, and `backtester::` 136/136)

## Risks / Notes
- `compareOverlayService.ts` intentionally keeps `displayBars = []` on intraday timeframes (daily history only); `ICT_SMT_DIVERGENCE` degrades gracefully to an `'unavailable'` legend diagnostic on intraday charts without matching peer bars.
- Backtester `secondarySymbol` is wired at contract/AST/engine level; no `BacktesterPanel.tsx` UI input was added in this phase.
- `docs/changes/2026-12-30_IST_ICT_0A_STARTER_TEMPLATES.md` resides on `feat/ict-0a-starter-templates` until merged (plain text).
- Manual Windows portable EXE rebuild required to verify all ICT overlays/models/SMT at runtime.

## Next
- Review/commit `feat/ict-4-smt-divergence`.
- Optional Concept #1 (`Intro`) help/glossary docs, merge stacked ICT branches (`feat/ict-0a-starter-templates` .. `feat/ict-4-smt-divergence`), then manual Windows portable rebuild and runtime acceptance.
