# ACP-01 — draw every historical chart pattern on the chart

Date: 13 December 2026 (IST)
Branch: `feature/auto-chart-patterns-rust` (GitHub only; the local project checkout is untouched)
Base: `main` `ac4028a2d1c630a0b0583c784c8982b7289d189f`

## Problem

The Chart Patterns chip evaluated the complete loaded series via the TypeScript chart-pattern worker (`evaluateToolbarChartPatterns` walks historical endpoints with a 220-bar rolling context and clusters nearby matches within 12 bars) and then drew **one** result: `selectBestChartPatternResult()` picks a single most recent drawable match, and only that overlay reached the canvas. Every other recognised historical pattern was discarded, so scrolling back through history showed nothing. The Historical Pattern Map, which can draw many patterns, was reachable only from *Scanner Window → Results* and started with `showVisibleGeometry: false`.

## Change

1. **Toolbar** (`src/components/Toolbar.tsx`). After a scan, the chip draws every remaining recognised pattern for the scanned instrument into the Historical Pattern Map with geometry enabled, and keeps the single most relevant pattern as the selected overlay (excluded from the map so nothing is drawn twice). When a new scan yields only the selected overlay and no additional map entries, any stale Pattern Map from a prior symbol is cleared. Active-chip detection also respects `timeframe`.
2. **Scan-context propagation** (`src/features/scanner/scannerPatternMap.ts`, `src/components/ChartCanvas.tsx`). `ScannerPatternMapEntry` now carries optional `patternStartDate`, `priceBasis`, `databasePath`, `contextBars`, `sourceBars`, and `timeframe`, forwarded by `buildScannerPatternDrawingOverlay()` and `ChartCanvas`'s marker-click selection handler. This allows `resolveScannerOverlayPriceBasis()` to fast-path Adjusted and non-Daily (`W`/`M`/`Q`/`Y`) historical patterns without redundant UI-thread re-evaluation or silent drops, while filtering out stale map markers/drawings when switching timeframes or databases.
3. **Historical spans stay drawable** (`src/components/ChartCanvas.tsx`). `buildScannerPatternMapGeometryDrawings()` computes `[Math.min(startIndex, entryIndex), Math.max(startIndex, entryIndex)]` and keeps a historical drawing visible while any part of its span intersects the viewport — not only while its final bar does.

## Deliberately unchanged

- Recognition rules, scoring, geometry builders, and the 54 detector IDs. Toolbar detection remains on the existing TypeScript Web Worker path (`evaluateToolbarChartPatterns` / `workerClient.ts`); unifying the Toolbar onto the native Rust scanner is tracked separately under ACP-02.
- The native scan contract, all Rust source, `Cargo.lock`, release profiles, and the BUILD-01 shared `target` policy.
- Scanner Window behaviour, raw `.eod` files, databases, and corporate-action flows (this path is read-only).

## Validation

- Automated tests added in `src/plugins/scanner/__tests__/scannerPatternMap.test.ts`, `src/components/__tests__/ToolbarChartPatternChipCHIP01.test.tsx`, `src/components/__tests__/ScannerOverlayGeometry.test.ts`, and `src/components/__tests__/ScannerChartRouting.test.ts`.
- Verified via GitHub Actions `Renderer CI` (typecheck, full Vitest suite, Vite build).
- No Rust source changed, so the mandatory `rustfmt --check` gate and Cargo checks are unaffected.

## Remaining acceptance

- Portable Windows rebuild, then: open a long-history symbol (on both Daily and Weekly, Adjusted and Raw), press **Chart Patterns**, scroll back several years, and confirm historical patterns draw with boundaries and levels without dropping on non-Daily timeframes.
- Not covered: ACP-02 (native Rust toolbar unification & score/window alignment), ACP-03 (automatic re-scan on symbol/timeframe change), and ACP-04 onward (multi-scale recognition, developing/near-breakout stages, VCP/base/retest setups, dedicated visual Pattern Scanner, historical pattern statistics).
