# Time frames on tabs, tiles, the Chart menu and Ctrl+K (UX-04) — 25 December 2026 IST

**Status:** merged on 26 December 2026 with [PR #393](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/393) and tested in the application, build `20261226.034226` ([results](2026-12-26_IST_MERGED_DESIGN_AND_BACKTESTER_APP_TEST_RESULTS.md)). `5m` in Ctrl+K failed in the daily database, was repaired in [PR #401](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/401) and passes since build `20261226.123103`. The text below was written before the merge.

On the branch `claude/time-frame-on-tabs`, on top of [PR #390](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/390), which stands on #389 and #388. Those three are to be merged first, in the order #388, #389, #390. Not tested in the application. TypeScript only. Step 4 of the build order of the design audit of 25 December 2026, approved by the owner.

## What was missing

A daily and a 5m tab of one symbol looked the same until the pointer rested on them. Tiles did not name their time frame in the header. Chart > Timeframe and the Ctrl+K search offered Daily to Yearly only.

## What changed

- **Tabs:** the short text of the time frame, such as D or 5m, after the symbol. A tab may be 168 px wide instead of 140 px, so that the symbol keeps its room. A long symbol is cut first. A blank tab shows none. Screen readers hear the symbol with the time frame.
- **Tiles:** the same text in the header, after the exchange. A long symbol is now cut with dots in a narrow tile.
- **Chart > Timeframe:** below Daily to Yearly now 1, 3, 5, 15 and 30 minutes and 1 and 4 hours. The time frame of the chart is always listed and ticked, also when it is another one, such as 100 ticks.
- **Ctrl+K:** every time frame of the chart header's menu, the person's own ones too. `5m`, `5 minutes` and `intraday` find them. They show once something is typed. The five old entries keep their keys and their place in the recent list.

The rules are those of [chartTimeFrameMenu.ts](../../src/features/charts/chartTimeFrameMenu.ts), which the header's menu already uses.

## Known limits

- The Chart menu and Ctrl+K do not know which data a symbol has. Without intraday data the chart says so itself, as it does for a saved tab. The header's menu still grays such entries out.
- In Ctrl+K symbols stand above commands. If a symbol matches the typed text, `> 5m` shows commands only. Since the fix of 26 December 2026 (below), a time frame typed by its short text, such as `5m`, stands above the symbols.
- A new tab still starts on daily, as before.
- The old native menu of the desktop shell (`main.rs`) was not changed. It has Daily to Yearly.

## Files

- Changed: `src/components/ChartTabs.tsx`, `TileHeader.tsx`, `CommandPalette.tsx`; `src/features/app/appMenuModel.ts`, `menuCommandRouter.ts`, `commandPaletteSources.ts`; `src/features/charts/chartTimeFrameMenu.ts`
- New test: `src/features/app/__tests__/timeframeVisibilityUX04.test.tsx`

No backup under `backups/` was made: the change was written in a fresh clone on Linux, and the branch holds the state before it.

## Checks

The packages of the project were not installed where this was written. The typecheck, the whole renderer test suite and the build run in the Renderer CI of the pull request.

## Windows checks

1. Open one symbol in two tabs, D and 5m. Expect "D" and "5m" on the tabs.
2. Change the time frame in the header. Expect the tab to follow at once.
3. Open a 2×2 view with different time frames, at 100% and 150%. Expect each tile to name its own, with price and buttons still readable.
4. Chart > Timeframe > 15 minutes. Expect the chart to change and the tick to move.
5. Press Ctrl+K, type `5m` and press Enter. Expect a 5m chart.
6. Open six or more tabs. Expect the scroll arrows as before.

## Fix after the application test of 26 December 2026

- **Fault:** in the daily database, Ctrl+K, `5m` and Enter opened the BSE symbol 1005MFL30, not a 5-minute chart (Windows check 5). The symbols that contain "5M" stood above the command. In a database without such a symbol the check passed.
- **Fix:** the time frame whose short text is the typed text stands first (`typedTimeframeFirst` in `commandPaletteSources.ts`). A symbol with that very name still stands first, and D, W, M, Q and Y stay below the symbols.
- **Checks:** typecheck PASS; `timeframeVisibilityUX04.test.tsx` with one new test, `commandPaletteSources.test.ts` and `src/components/__tests__` PASS (564 tests). Not tested in the application: it needs a rebuild.
- **Backup (in the worktree `merge-build-test-eod-4f46a1`, `backups`):** `pre_opencode_changes_20261226_045052_palette_timeframe_first`.
