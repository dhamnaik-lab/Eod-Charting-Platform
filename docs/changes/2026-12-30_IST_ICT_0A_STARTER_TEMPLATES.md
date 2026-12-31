# Phase ICT-0A — Zero-Engine-Change ICT Backtester Starter Templates — 30 December 2026 IST

- **Branch / worktree:** `feat/ict-0a-starter-templates` (`C:\Users\dharm\.gemini\antigravity\worktrees\EOD Charting Platform\implement_ict_indicators`, branched from `main @ 05a188fc`). Uncommitted.
- **Backup:** `backups/pre_opencode_changes_20261230_114927_ict_0a_starter_templates`.
- **Scope:** Phase ICT-0A only — appended 4 ICT-style Backtester starter templates using existing `BACKTEST_FORMULA_FUNCTIONS` with zero changes to `Renderer.ts`, legacy `ORDER_BLOCKS`/`FVG`, Scanner parsing, or Rust.

## Changes
- **Starter templates (`src/features/backtester/strategyRequest.ts`):**
  - Appended 4 long-only starter templates to `BACKTEST_STARTER_TEMPLATES` (existing 6 templates preserved unchanged):
    1. `ict-turtle-soup-20` — `ICT Turtle Soup (20-Bar Sweep & Reclaim)`
    2. `ict-displacement-momentum` — `ICT Displacement Momentum`
    3. `ict-3bar-fvg-impulse` — `ICT 3-Bar FVG Impulse`
    4. `ict-ipda-20-60-discount-reclaim` — `ICT IPDA 20/60 Discount Reclaim` (uses 20-bar lookback per plan spec)
- **Unit tests (`src/features/backtester/__tests__/strategyRequest.test.ts`):**
  - Added `includes Phase ICT-0A starter templates that compile and build valid daily and 5m intraday requests` verifying unique template IDs, formula condition/expression compilation, and zero-refusal Daily, `5m` Intraday (`squareOffMinute: 915`, `nseIntraday` itemized cost preset), and Delivery (`nseDelivery` itemized cost preset) requests.
  - Note: test passes both `costPreset` and `costModel: INDIA_COST_PRESETS[...]` because `buildBacktestRequest()` reads `strategy.costModel` (matching `BacktesterWindow.tsx`).
- **Inventory (`FILE_INVENTORY.md`):**
  - Linked this change record in the Backtester window and chart marks row.

## Verification
All commands run serially in the worktree via a `node_modules` directory junction targeting `E:\TA Projects\EOD Charting Platform\node_modules`:
- `npx --no-install vitest run src/indicators/__tests__/prefixStability.test.ts` — **PASS** (`1 passed`, `237 passed`, exit 0)
- `npx --no-install vitest run src/features/backtester/__tests__/` — **PASS** (`7 passed`, `96 passed` including `strategyRequest.test.ts` `39 passed`, exit 0)
- `npx --no-install tsc --noEmit` — **PASS** (exit 0)
- Rust / Cargo / `rustfmt`: not required (zero Rust files modified).

## Risks / Notes
- All 4 templates stay long-only (`side: 'long'`), preserving the V6 daily NSE/BSE cash-shorting guard, intraday `squareOffMinute`, and India statutory cost presets.
- `ICT IPDA 20/60 Discount Reclaim` uses the 20-bar lookback specified in Phase ICT-0A; full 20/40/60 IPDA functions belong to Phase ICT-1.
- A manual Windows portable EXE rebuild is needed to see the new templates in a packaged desktop executable.

## Next Phase Readiness
- **Phase ICT-0B (`RenderableZone` + `src/indicators/ict/core.ts` + `src-tauri-shell/src/native_scanner/ast/ict_core.rs` + parity fixtures):** Ready to start on a new branch once Phase ICT-0A is reviewed/merged. Not started.
