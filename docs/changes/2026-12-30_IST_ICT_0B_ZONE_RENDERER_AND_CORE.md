# Phase ICT-0B — Zone Renderer & Shared Causal Core — 30 December 2026 IST

- **Branch / worktree:** `feat/ict-0b-zone-renderer-core` (`C:\Users\dharm\.gemini\antigravity\worktrees\EOD Charting Platform\implement_ict_indicators`, branched from `main @ 05a188fc` after committing Phase ICT-0A as `c61046a4` on `feat/ict-0a-starter-templates`). Uncommitted.
- **Backup:** `backups/pre_opencode_changes_20261230_123346_ict_0b_zone_renderer_core`.
- **Scope:** Phase ICT-0B only — added the `RenderableZone` Canvas box-rendering primitive and canonical TS <-> Rust causal math core (`ict/core.ts` and `ast/ict_core.rs`) locked by a shared daily + 5m intraday parity fixture. Zero Phase ICT-1 catalog indicators, `ChartIndicator` union variants, or Backtester ICT AST expression nodes added yet.

## Changes
- **Zone rendering primitive:**
  - `src/indicators/base.ts`: added `RenderableZoneState`, `RenderableZone`, and optional `zones?: RenderableZone[]` on `RenderableOverlay`.
  - `src/engine/Renderer.ts`: added viewport-culled `drawOverlayZones()` supporting translucent fill, border, optional dashed CE midline, and compact pill label.
  - `src/engine/ChartEngine.ts`: imported `drawOverlayZones` and invoked it pre-candle for `overlay.zones?.length` (`axisWidthChange` deferral untouched).
- **Canonical causal core (TS & Rust):**
  - `src/indicators/ict/types.ts`: shared constants (`ICT_MAX_ACTIVE_ZONES_PER_SIDE = 32`, defaults, `ICT_EPSILON = 1e-9`) and types (`ConfirmedPivot`, `DisplacementBar`, `IctZone`, `StructureEvent`, `LiquidityPool`, `SessionLevel`).
  - `src/indicators/ict/core.ts`: `detectSwings`, `computeWilderAtr`, `detectDisplacement`, `displacementDirections`, `extractSessionLevels`, `priorDayLevelsPerBar`, `pushActiveZone`, `updateZones`, and `simulateFvgZoneLifecycle`.
  - `src-tauri-shell/src/native_scanner/ast.rs` & `src-tauri-shell/src/native_scanner/ast/ict_core.rs`: registered `pub(crate) mod ict_core;` and mirrored all Phase ICT-0B primitives 1:1 (reusing `super::wilder_atr`). Standard Scanner `allow_backtester_ext = false` isolation untouched.
- **Tests & parity fixture:**
  - `src/indicators/__tests__/prefixStability.test.ts`: extended `seriesOf()` with `zones created` and `zones ended` snapshots and added causal-zone acceptance + retroactive mutation detection tests (no `CHANGES_PAST_VALUES` additions).
  - `src/indicators/ict/__tests__/ictCore.test.ts`: unit tests for swing confirmation timing/tie-breaking/flat ranges, Wilder ATR parity vs `technicalindicators`, displacement thresholds/zero-range bars, `olderBarsNotLoaded` session levels, close/wick mitigation, inversion freezing, 32-zone FIFO cap, and `drawOverlayZones` culling + 32-zone/10k-bar perf smoke.
  - `src/features/scanner/__tests__/backtesterIndicatorParity.test.ts` & `src/features/scanner/fixtures/backtesterIctParityFixtures.v1.json`: shared daily (240 bars) + 5m intraday (225 bars) fixture locked in both Vitest and Rust `ict_core::tests`.
- **Inventory:** updated `FILE_INVENTORY.md` with an ICT causal core & zone renderer row.

## Verification
All commands run serially in the worktree (TS via `node_modules` junction; Rust via shared `CARGO_TARGET_DIR = "E:\TA Projects\EOD Charting Platform\target"`):
- `npx --no-install vitest run src/features/scanner/__tests__/backtesterIndicatorParity.test.ts` — **PASS** (`1 passed`, `3 passed`)
- `npx --no-install vitest run src/indicators/__tests__/prefixStability.test.ts` — **PASS** (`1 passed`, `239 passed`)
- `npx --no-install vitest run src/indicators/ict/__tests__/ictCore.test.ts` — **PASS** (`1 passed`, `6 passed`)
- `npx --no-install vitest run src/features/backtester/__tests__/` — **PASS** (`7 passed`, `95 passed`)
- `npx --no-install tsc --noEmit` — **PASS** (exit 0)
- `npm run build:renderer` — **PASS** (built `dist/` in 8.05s, exit 0; also satisfies `tauri::generate_context!()` during Rust tests)
- `rustfmt --edition 2021 --check src-tauri-shell/src/native_scanner/ast.rs src-tauri-shell/src/native_scanner/ast/ict_core.rs` — **PASS** (exit 0)
- `cargo test --manifest-path src-tauri-shell/Cargo.toml --lib -j 1 ict_core -- --nocapture` — **PASS** (`2 passed`, `202.42s` compile+run; TS/Rust parity `<= 1e-9` on daily and 5m series)
- `cargo test --manifest-path src-tauri-shell/Cargo.toml --lib -j 1 native_scanner::ast::tests:: -- --nocapture` — **PASS** (`22 passed`, `1.61s`)

## Risks / Notes
- First unfiltered `cargo test` run hit missing `dist/` and LLVM OOM during parallel `(lib)` + `(lib test)` compilation; resolved cleanly via `npm run build:renderer` and `--lib -j 1`.
- Legacy `ORDER_BLOCKS` and `FVG`, Scanner `allow_backtester_ext = false`, and Backtester safety rules remain untouched.
- No manual Windows portable EXE rebuild required yet (no user-facing ICT indicators registered until Phase ICT-1).

## Next Phase Readiness
- **Phase ICT-1 (Structure, Liquidity & Macro Suite — 15 concepts):** Ready to start on a new branch once Phase ICT-0B is reviewed/committed. Not started.
