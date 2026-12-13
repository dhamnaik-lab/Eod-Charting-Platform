# ACP-01 — draw every historical chart pattern on the chart

Date: 12 December 2026 (IST)
Branch: `feature/auto-chart-patterns-rust` (GitHub only; the local project checkout is untouched)
Base: `main` `ac4028a2d1c630a0b0583c784c8982b7289d189f`

## Problem

The Chart Patterns chip evaluated the complete loaded series — `evaluateToolbarChartPatterns` walks every historical endpoint and groups repeated matches into episodes — and then drew **one** episode: `selectBestChartPatternResult()` picks a single most recent drawable result, and only that overlay reached the canvas. Every other recognised episode was computed and discarded, so scrolling back through history showed nothing. The Historical Pattern Map, which can draw many episodes, was reachable only from *Scanner Window → Results* and started with `showVisibleGeometry: false`.

## Change

1. **Toolbar** (`src/components/Toolbar.tsx`). After a scan, the chip draws every recognised episode of the scanned instrument into the Historical Pattern Map with geometry enabled, and keeps the single most relevant episode as the selected overlay. The selected episode is excluded from the map so nothing is drawn twice.
2. **Historical spans stay drawable** (`src/features/scanner/scannerPatternMap.ts`, `src/components/ChartCanvas.tsx`). Map entries carry `patternStartDate`, and a drawing is rendered while any part of its span intersects the viewport — not only while its final bar does. Scrolling into an earlier structure now shows that structure.

## Deliberately unchanged

- Recognition rules, scoring, geometry builders and the 54 detector IDs. The renderer still only requests, filters, clusters and draws; detection stays on the existing evaluated path, which is the native (Rust) scan whenever the shell advertises support.
- The native scan contract, all Rust source, `Cargo.lock`, release profiles and the BUILD-01 shared `target` policy.
- Scanner Window behaviour, the `evaluateToolbar` worker contract, raw `.eod` files, databases and corporate-action flows (this path is read-only).

## Validation

| Check | Command | Result |
|---|---|---|
| Renderer typecheck | `tsc -p tsconfig.json --noEmit` | PASS |
| Renderer suite | `vitest run` | PASS — 317 files, 2363 tests (1 skipped) |

`src/components/__tests__/ScannerChartRouting.test.ts` now injects the two new toolbar drawing hooks into its extracted-handler harness.

No Rust source changed, so the mandatory `rustfmt --check` gate and the cargo checks are unaffected by this change.

## Remaining acceptance

- Portable Windows rebuild, then: open a long-history symbol, press **Chart Patterns**, scroll back several years, and confirm the episodes draw with boundaries and levels.
- Not covered: multi-scale recognition controls, developing/near-breakout stages, VCP/base/retest setups, a dedicated visual Pattern Scanner, and historical pattern statistics (ACP-04 onward).
