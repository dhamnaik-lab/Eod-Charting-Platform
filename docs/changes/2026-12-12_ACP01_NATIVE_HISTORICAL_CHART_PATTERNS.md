# ACP-01 — Native historical chart-pattern drawings from the Chart Patterns chip

Date: 12 December 2026 (IST)
Branch: `feature/auto-chart-patterns-rust` (GitHub only; no local project checkout was modified)
Base: `main` `ac4028a2d1c630a0b0583c784c8982b7289d189f`

## Problem

The Chart Patterns toolbar chip scanned the complete historical series but drew
**one** episode: `selectBestChartPatternResult()` picks a single most recent
drawable result and only that overlay reached the canvas. Historical pattern
findings could be produced and then silently discarded, so scrolling back
through the chart showed nothing. The Historical Pattern Map already had the
missing capability, but it was reachable only from Scanner Window → Results and
started with `showVisibleGeometry: false`.

## Change

1. **Native-first historical evaluation** (`src/features/chartPatterns/historicalChartScan.ts`).
   The toolbar now asks the existing Rust scan executor for one explicit target
   with `evaluateHistory: true` and a bounded lookback. The Rust executor already
   groups repeated daily matches into episodes and returns the pattern geometry,
   so no recognition rule was duplicated in TypeScript.
   - Uses the chart's own price basis (`raw`, or canonical adjusted `eod_adjusted/`).
   - Rejects results below the accepted `minScore`, other instruments, and
     non-pattern matches.
   - Reuses the accepted 12-bar same-family clustering.
   - If the installed shell cannot evaluate the selection natively (older shell,
     non-canonical adjustment, oversized rule set), it returns
     `typescript-required` and the toolbar keeps the existing off-thread
     TypeScript worker path. A native attempt that falls back is never drawn.
   - No alert rules are evaluated by this path.
2. **Toolbar wiring** (`src/components/Toolbar.tsx`). The chip draws every
   recognised episode into the Historical Pattern Map with geometry enabled, and
   keeps the single most relevant episode as the selected overlay. The worker is
   now created only when the TypeScript path is actually used.
3. **Historical spans stay visible** (`src/features/scanner/scannerPatternMap.ts`,
   `src/components/ChartCanvas.tsx`). Map entries carry `patternStartDate`, and a
   drawing is rendered while any part of its span intersects the viewport, not
   only while its final bar does. Scrolling into an earlier structure now shows
   the structure instead of nothing.

## Deliberately unchanged

- Recognition rules, geometry builders, scoring and the 54 detector IDs.
- Native scan contract, Rust crates, `Cargo.lock`, release profiles, and the
  BUILD-01 shared `target` policy.
- Scanner Window behaviour and the TypeScript `evaluateToolbar` contract.
- Raw `.eod` files, databases and corporate-action flows (this path is read-only).

## Validation

| Check | Command | Result |
|---|---|---|
| Renderer typecheck | `npx tsc --noEmit -p tsconfig.json` | PASS |
| Focused Vitest | `historicalChartScanACP01.test.ts`, `ToolbarChartPatternChipCHIP01.test.tsx`, `scannerPatternMap.test.ts`, `ScannerOverlayGeometry.test.ts` | PASS (4 files, 29 tests) |

No Rust source changed, so the mandatory `rustfmt --check` gate and the Rust
cargo checks are not affected by this change.

## Remaining acceptance

- Windows Tauri build and portable rebuild are required to exercise the native
  path at runtime (the Rust engine is unchanged, but the new renderer wiring needs
  the user's manual portable rebuild).
- Live check: open a long-history symbol, press **Chart Patterns**, scroll back
  several years, and confirm every episode draws with boundaries and levels.
- Not covered here: multi-scale recognition controls, developing/near-breakout
  stages, VCP/base/retest setups, the dedicated visual Pattern Scanner, and
  historical pattern statistics (ACP-04 onward).
