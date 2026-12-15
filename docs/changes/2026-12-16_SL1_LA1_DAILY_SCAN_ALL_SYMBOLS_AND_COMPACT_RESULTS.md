# SL-1 and LA-1: Daily Scan Covers All Symbols; Compact Results Layout (16 December 2026 IST)

## Status

**Implemented, not verified.** The agent ran no test, typecheck or build.

## SL-1: whole-exchange Daily Scan

**Finding.** "Whole exchange (up to 500 symbols)" used the Run tab's saved **Max symbols**
setting (500 in the owner's profile). The symbol list is ordered A to Z, so every Daily Scan
covered only the first 500 NSE equities (A to BPL) of the 3,325 active ones (EQ, BE, BZ, SM,
ST, SZ in the owner's database, read-only check). The database query allows up to 50,000 and
the native scanner up to 5,000 explicit targets.

**Change.**

- `src/features/scanner/dailyScan.ts`: `DAILY_SCAN_MAX_SYMBOLS` (= native
  `maxExplicitTargets`, 5,000), `DAILY_SCAN_SYMBOL_LIST_LIMIT` (50,000),
  `capDailyScanTargets`, `formatDailyWholeExchangeLabel`; `formatDailyScanSummary` accepts
  `totalSymbols` and, when the scan was cut, says "5,000 of 22,742 symbols" and adds
  "Scanned only the first 5,000 of 22,742 symbols (alphabetical); use a watchlist to scan the
  rest."
- `src/components/ScannerWindow.tsx`: a whole-exchange **Daily Scan** lists every symbol and
  caps at 5,000; the Run tab keeps its Max symbols setting unchanged. The Daily Scan option
  reads "Whole exchange (3,325 symbols)" from a background count when the Daily section is
  open (or "first 5,000 of N" above the cap; "all symbols" while counting).

**Expect** a full NSE TypeScript-backend scan to take roughly 13 to 15 minutes (500 symbols
took about 2). Syncing Adjusted EOD (native backend) and DS-3 (cache with alert rules) are the
speed fixes; neither is part of this change.

## LA-1: compact results layout

`src/components/ScannerWindow.tsx`:

- The status line is one line with an ellipsis; the full text (backend and cache notes) is the
  tooltip.
- Stage tiles are one-line chips ("Near Breakout 23").
- The nine result filters moved into a **Filters** dropdown that shows the active count
  ("Filters (2)"); Table/Cards toggle, Reset filters, the match count and price basis stay on
  the bar.
- Pattern Map and Statistics share one compact row; Statistics takes the full width when
  expanded. Labels shortened to "Pattern Map" and "Statistics (causal)".
- Chart Cards: ordered best quality first, with results from non-pattern scanners (for example
  52-Week High rules added for alerts) after the patterns (`sortResultsForCards`). The table
  order is unchanged.
- Card size control **S / M / L** (minimum card width 240 / 300 / 380 px; about 6 / 5 / 4 per
  row at 1080p). Not persisted.

`src/components/PatternChartCardGrid.tsx`: optional `cardMinWidth` prop (default 280, the old
value). `src/components/PatternChartCard.tsx`: the mini chart keeps its aspect ratio so larger
cards get a taller chart.

## Tests

New `src/features/scanner/__tests__/dailyScanSL1LayoutLA1.test.ts`: cap and label, summary
wording with and without a cut, Daily-only wiring, card order, size presets and grid width,
compact-controls source checks. Existing source-text tests were checked against the edits
(test ids, `controlsStyle`, `resultsCardsAreaStyle`, the "matches" / price-basis order, the
Pattern Map block before the Statistics block).

## Not changed

- The Run tab's Max symbols and its scans; BSE "whole exchange" has no equity filter (it lists
  every active BSE instrument and is cut at 5,000, which the summary reports).
- Layout B (review layout), scan speed, DS-2, DS-3, scoring, detection, Rust.

## Owner validation (PowerShell 7, from the worktree)

```powershell
Set-Location "E:\TA Projects\EOD Charting Platform\.claude\worktrees\new-session-52fbd1" && npm.cmd run typecheck:renderer && npx.cmd vitest run src/features/scanner/__tests__/dailyScanSL1LayoutLA1.test.ts src/features/scanner/__tests__/dailyScanDS1.test.ts src/features/scanner/__tests__/nativeScannerParityNS01.test.ts src/features/scanner/__tests__/patternScannerDashboardACP06B1.test.ts src/features/scanner/__tests__/patternScanCacheACP10.test.ts src/components/__tests__/PatternChartCardsACP06B2.test.ts src/components/__tests__/ScannerRawPricesLabel.test.ts src/components/__tests__/ScannerWindowLifecycleACP06.test.ts src/components/__tests__/ScannerWatchlistActionACP06B3.test.ts src/components/__tests__/ScannerChartRouting.test.ts src/features/chartPatterns/__tests__/outcomeStatsACP09.test.ts src/plugins/scanner/__tests__/wp08NativeDefaultAndInternalUi.test.ts src/features/chartPatterns/__tests__/overlayPaletteOV2.test.ts && git add src/components/ScannerWindow.tsx src/components/PatternChartCardGrid.tsx src/components/PatternChartCard.tsx src/features/scanner/dailyScan.ts src/features/scanner/__tests__/dailyScanSL1LayoutLA1.test.ts docs/changes/2026-12-16_SL1_LA1_DAILY_SCAN_ALL_SYMBOLS_AND_COMPACT_RESULTS.md && git commit -m "feat(scanner): SL-1 Daily Scan covers all exchange symbols; LA-1 compact results layout and card sizes" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

## Backup

`backups\pre_opencode_changes_20261216_032939_daily_scan_all_symbols_layout_a` in the worktree.
