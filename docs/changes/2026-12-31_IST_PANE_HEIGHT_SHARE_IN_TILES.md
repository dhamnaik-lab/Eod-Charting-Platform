# Pane heights as a share of the chart, for tabs with several charts — 31 December 2026 IST

After [free height for indicator panes](2026-12-31_IST_FREE_INDICATOR_PANE_HEIGHT.md) the owner wrote that the height matters most "in Chart Tab Group and tile mode", and approved three points: "Share-based heights, smaller start, 60 px price minimum, with backup and tests; no rebuild yet". On the branch `claude/tile-pane-share-height`, from `main @ 5a7ea3da`. **Merged** as [PR #471](https://github.com/dhamnaik-lab/TickAnvil/pull/471) (`main @ 717582dc`) on 31 December, 11:58 IST, **built** from that commit, and **tested by the owner in the Windows application: "All tests pass".**

## Why

On a 1920 x 1080 screen at 125 % one chart has 582 pixels for prices and panes, and a chart in a 2 x 2, 3 x 2 or 4 x 2 tab has 244. Heights were pixels, so a pane of 104 pixels was 18 % of the one and 43 % of the other. A pane set to 52 % of a maximized chart took 66 % back in its grid.

## What is different

| Before | Now |
| --- | --- |
| A height was saved in pixels | It is a share of the chart, the same in a grid, maximized and in a larger window |
| A new pane was 104 pixels | A fifth of the chart, up to 104 pixels; lower when many panes would leave the prices less than about a third (up to 180 pixels) |
| The price chart kept about a third, up to 180 pixels | It keeps 60 pixels. On a very low chart with many panes a third of the chart, at most 60 |

Prices at the start, and the highest pane, in a chart of 244 pixels:

| Indicators | Prices, before | Prices, now | Highest pane, before | Highest pane, now |
| --- | --- | --- | --- | --- |
| 1 | 139 | 196 | 162 | 184 |
| 2 | 82 | 148 | 122 | 144 |
| 3 | 82 | 100 | 82 | 104 |

A pane is still at least 40 pixels, so on a low chart a small share can be more than it was.

## How a share is saved

- In the same field as before, `indicatorPaneHeights`: the number is the height on a chart of 580 pixels (`REFERENCE_CHART_HEIGHT`). No new field and no new version of the workspace.
- A height saved before in pixels is read as it is. On a chart of about 580 pixels nothing changes; a pane that was sized in a small tile becomes smaller there and has to be dragged once.
- 104 means "nobody has sized this pane". A pane dragged to exactly that is saved as 104.01.
- An older build can open the workspace. It reads the numbers as pixels, inside its own limits.
- A drag saves the heights on the screen of all open panes of that chart. A drag that ends where it began saves nothing new.

## Where

[indicatorPaneLayout.ts](../../src/engine/indicatorPaneLayout.ts) (`wantedPaneHeights`, `savedPaneHeight`, `minimumPriceHeight`, `dragPaneEdge`); `computeChartLayout` in [ChartEngine.ts](../../src/engine/ChartEngine.ts); [ChartCanvas.tsx](../../src/components/ChartCanvas.tsx); `normalizeIndicatorPaneHeight` in [chartIndicatorPaneService.ts](../../src/features/charts/chartIndicatorPaneService.ts). Tests: [indicatorPaneLayout.test.ts](../../src/engine/__tests__/indicatorPaneLayout.test.ts), `chartStoreUndo.test.ts`, and one price in `drawingHitTestCandidatesPERF01.test.ts`, which lay above the price chart with the new start heights.

Backups, in the worktree `indicator-pane-height-3e461e`: `backups/pre_opencode_changes_20261231_114718_tile-pane-share-height` and `backups/pre_opencode_changes_20261231_115129_tile-pane-share-height-hit-test`.

## Checks

- PASS: `npx tsc -p tsconfig.json --noEmit`.
- All renderer tests, in three shards: 6,926 of 6,927 passed, 1 skipped as before. In the first run the third shard had two failures: the price in `drawingHitTestCandidatesPERF01.test.ts`, corrected, and the 5 second limit of `renkoLive.test.ts`. That shard then passed in full.
- Seen in a browser (renderer only, made-up prices, 1536 x 824): the start heights in 2 x 1, 2 x 2 and 3 x 3; a drag in one tile, which leaves the others; the highest pane; a chart sized while maximized (25 % and 28 %) and back in its grid (25 % and 29 %); the grid changed; saving and reading; the double-click. No error in the console.
- Seen there too: at 48 pixels the three value labels of MACD do not fit and lie partly on each other.
- GitHub check of `bb031e07` (renderer tests, type check and build): PASS.
- Portable build from `main @ 717582dc` on 31 December: PASS, build `20261231.122405`, EXE SHA-256 `15BD8E2BD0AEE02220879FFB809D2FD1100C246EAC037EDB5F267CF2F85EF1A7`. The same warning as before, a Rust function that is not used (`event_date_identity.rs`).
- In the application, by the owner on 31 December: PASS ("All tests pass"). The points to test: start heights in a 4-chart tab, a drag in one tile, maximize and restore, a single chart, a restart, the sidebar (one click, double-click, dragging onto the chart) and the grip.
