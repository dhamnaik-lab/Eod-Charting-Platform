# Free height for indicator panes, and a double-click in the sidebar — 31 December 2026 IST

The owner asked for free height in place of the fixed height, read the review, and approved its six points: "Backup, free height, corrected dragging and focused tests; no maximize or equal heights". From `main @ 749c38a6`. On the branch `claude/indicator-pane-height-3e461e`, merged as [PR #469](https://github.com/dhamnaik-lab/TickAnvil/pull/469) (`main @ 5a7ea3da`) on 31 December, 11:07 IST, and built from that commit. Tested by the owner in the Windows application in the later build `20261231.122405`: "All tests pass". Before that the renderer was looked at in a browser with made-up prices.

**Changed the same day** by [pane heights as a share of the chart](2026-12-31_IST_PANE_HEIGHT_SHARE_IN_TILES.md): heights are no longer pixels, a pane starts lower on a low chart, and the price chart keeps 60 pixels in place of about a third.

## What is different

| Before | Now |
| --- | --- |
| A pane was 72 to 168 pixels high, whatever the size of the chart | At least 40 pixels, and no greatest height: the price chart and the other panes keep their least heights, the rest is free |
| A drag began at the saved height. On a chart too short for the saved heights, 28 pixels of the mouse moved the pane by 8 | A drag begins at the height on the screen, and the line follows the pointer pixel for pixel |
| Every line took its height from the price chart, and moved the panes above | A line between two panes changes only these two. The top line trades with the price chart. A collapsed pane is passed over |
| The blue guide line went on when the pane had stopped | It stops with the pane |
| Too many panes took the whole price chart (five panes on 300 pixels left 0) | The price chart keeps about a third, up to 180 pixels. Many panes may press it to 72 pixels, or a third of a very low chart. After that the panes go below 40 |
| Without room, all panes shrank by the same number of pixels | The tallest shrink first, to one common height |
| The line could be caught on 4 pixels | On 9 pixels, ending above the buttons of the pane |
| A short grey bar (the grip) stood in the middle of the line all the time | The grip is seen, in blue, only with the mouse on the line or the line reached with Tab |
| A double-click on the line did nothing | It gives that pane its default height again (104 pixels). "Reset indicator pane heights" in the tool dock resets all, as before |

A pane lower than 60 pixels has fewer labels on its scale, so that they do not lie on each other. From 60 pixels on the scale is as before.

## Indicators in the sidebar

Asked by the owner before the pull request. One click of the mouse on an indicator in the sidebar put it on the chart, and a double-click put it there three times (two clicks and the double-click). Now one click adds nothing and a double-click adds it once. The + button, Enter and Space on the row, and dragging it onto the chart are as before. In [Sidebar.tsx](../../src/components/Sidebar.tsx); test: [sidebarIndicatorDoubleClick.test.ts](../../src/components/__tests__/sidebarIndicatorDoubleClick.test.ts).

## To know

- Heights are saved in pixels, in the same fields as before. A pane that a small window squeezes has its height back in a larger one, unless a line was dragged in the small window: then the heights on the screen are saved for all open panes of that chart.
- An older build cuts saved heights to 72 to 168 pixels when it opens the workspace.
- A line stops when the pane beside it is at 40 pixels, even if a pane further away has room.
- At 40 pixels a pane with several value labels (MACD) shows only the labels that fit.
- Heights are a view, not a step of undo, as before.

## Where

- New [indicatorPaneLayout.ts](../../src/engine/indicatorPaneLayout.ts): the least heights, `fitPaneHeights` and `dragPaneEdge`. `computeChartLayout` in [ChartEngine.ts](../../src/engine/ChartEngine.ts) uses it.
- [ChartCanvas.tsx](../../src/components/ChartCanvas.tsx) (drag, arrow keys, reset), [ChartPaneControlsOverlay.tsx](../../src/components/ChartPaneControlsOverlay.tsx) (the line).
- `setIndicatorPaneHeights` in [chartStore.ts](../../src/store/chartStore.ts) and [chartTabStateMutationService.ts](../../src/features/charts/chartTabStateMutationService.ts); the limit is gone from [chartIndicatorPaneService.ts](../../src/features/charts/chartIndicatorPaneService.ts) and [workspacePersistence.ts](../../src/features/workspace/workspacePersistence.ts).
- `niceYTicks` in [ScaleManager.ts](../../src/engine/ScaleManager.ts): fewer labels under 60 pixels.
- Tests: new [indicatorPaneLayout.test.ts](../../src/engine/__tests__/indicatorPaneLayout.test.ts); additions in `ChartPaneControlsOverlay.test.tsx` and `chartStoreUndo.test.ts`; changed props in three others.
- Backup for the grip: `backups/pre_opencode_changes_20261231_110254_hide-pane-resize-grip`. Backup for the sidebar: `backups/pre_opencode_changes_20261231_105454_sidebar-indicator-double-click`. Backups for the panes (in the worktree `indicator-pane-height-3e461e`): `backups/pre_opencode_changes_20261231_104146_free-indicator-pane-height` and `backups/pre_opencode_changes_20261231_104256_free-indicator-pane-height-tests`.

## Checks

- PASS: `npx tsc -p tsconfig.json --noEmit`.
- All renderer tests, `npx vitest run --exclude tmp/**` in three shards: 6,919 tests, 6,917 passed, 1 skipped, 1 stopped by its 5 second limit: `renkoLive.test.ts` "sits at multiples of its size and goes on from day to day", which is known for this in full runs. PASS: that file alone, 25 tests.
- Seen in a browser (renderer only, made-up prices, RSI, MACD and ATR, 546 pixels of chart): drags with the mouse to both limits, RSI at 222 pixels, MACD at 40, double-click, arrow key. With events sent by script: a drag on squeezed panes (28 asked, 28 moved, and back), a drag past a collapsed pane, the guide line at the limit. No error in the console.
- Seen in the browser, in the sidebar: one click on RSI adds nothing, a double-click on MACD adds one, Enter on the row adds one, + adds one.
- After the grip was hidden: PASS: the type check, and `npx vitest run src/components src/features/app src/store src/engine/__tests__/indicatorPaneLayout.test.ts` (1,003 tests). Seen in the browser: no grip at rest, blue with the mouse on the line, gone again after a drag.
- GitHub check of the last commit (`b7cb0e0a`, renderer tests, type check and build): PASS.
- Portable build from `main @ 5a7ea3da` on 31 December: PASS, build `20261231.111813`, EXE SHA-256 `EED807F19AE90B5EF88A827846807183A544EA21835BB39B6CF19E6FDBDFCC38`. One warning, a Rust function that is not used (`event_date_identity.rs`), not from this change.
- In the application, by the owner on 31 December, build `20261231.122405`: PASS ("All tests pass"), with the seven points of the later change, among them a 4-chart tab, a restart and dragging an indicator from the sidebar.
- Not checked before the build: dragging an indicator from the sidebar onto the chart, the Windows application, several charts in one window, a restart with a saved workspace (only the saving and reading of it, by a test).
