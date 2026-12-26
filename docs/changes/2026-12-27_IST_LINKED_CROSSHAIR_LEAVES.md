# The line of a linked crosshair goes away with the pointer — 27 December 2026 IST

On the branch `claude/linked-crosshair-leaves`, from `main @ 197ff239`. Not merged, not built and not tested in the application when this was written. TypeScript only; no Rust was changed.

## Why

The [test of several charts in one tab](2026-12-27_IST_MULTI_CHART_APP_TEST_RESULTS.md) found it: with the Crosshair link of a tab on, the line stayed on the other charts when the pointer left the chart. When the tab was shown again, the line stood in the upper left corner, with its price label in the wrong place. Both are older than the tabs.

## What changed

- **The line goes away with the pointer.** The chart under the pointer put its time into the store and never took it away. It now takes it away when the pointer leaves the chart, when the pointer stands where the chart has no bar, and when the chart is closed or its tab is hidden. The other charts then drop the line.
- **The chart under the pointer keeps its own crosshair,** also when it followed another chart just before.
- **The line stands in the right place.** Its place on the screen was worked out once, when it was set, and from no scales at all when the chart had not been drawn yet. It is now worked out at each draw, so it is right on a chart that has just loaded, was scrolled or changed its size.

The rules are in the new file `src/features/charts/linkedCrosshair.ts`. The other changes are in `src/components/ChartCanvas.tsx` and `src/engine/ChartEngine.ts`.

## Not changed

Which charts follow, the arrow tool, which shows no crosshair line, and the number of draws: a move of the crosshair still draws no chart again.

## Checks

| Check | Result |
| --- | --- |
| Renderer typecheck (`tsc -p tsconfig.json --noEmit`) | PASS |
| Whole renderer suite | PASS: 527 files and 5,019 tests, 1 skipped, run in three parts |
| Rust checks | Not run: no Rust was changed |
| In the application | Not run; needs a rebuild |

Seven tests are new: six in `linkedCrosshair.test.ts`, and one in `ChartLayerPartition.test.ts` for the place of the line. One line of source text in `chartTabLinksUX27.test.ts` was changed.

Backup, in the worktree `new-session-f4aa29`: `backups/pre_opencode_changes_20261227_030429_linked-crosshair`.

## To check in the application after a rebuild

Choose the crosshair tool, and switch the Crosshair link of a tab with several charts on.

1. Move over one chart: the others show the line on the same day. Leave the chart to the toolbar: no line stays.
2. Move from one chart straight to the next: the line follows, and the chart under the pointer keeps its own.
3. Leave the charts, show another tab and come back: no line, and no price label in a corner.
4. Hold the pointer on one chart and scroll it with the wheel: the lines of the others stand on the right day.
5. Switch the link off: no line stays.
