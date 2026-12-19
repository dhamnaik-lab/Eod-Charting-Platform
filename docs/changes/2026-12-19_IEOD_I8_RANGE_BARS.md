# IEOD-01 phase I8: range bars, the price step and the Ranges group (19 December 2026 IST)

## Status

**Merged as PR #283 (`main @ f2f489e`; all nine GitHub checks passed).** On 19 December 2026 IST the owner pulled, rebuilt and sent a screenshot of a 10 ranges chart of BTCUSD with the price step 0.5 saved, and wrote "looks done". Built on branch `feat/intraday-i8-range-bars`, cut from `main @ 963cc79`, which holds phases I1-I7. Owner-approved: on 19 December 2026 IST he pulled and rebuilt with phase I7, imported a one-day BTCUSD tick file, wrote "Checked by Importing BTCUSD 1 day Tick csv. Working." and then "Start phase I8". This is the last phase of the [design](../plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md). Decisions D1-D11 stand as written.

Phase I7 is merged as PR #282 (`main @ 963cc79`; GitHub's check passed). Its [record](2026-12-19_IEOD_I7_CHART_TOOLS.md) was written while that pull request was open; this change corrects its status line and the tracking documents.

**Backup:** none. The owner chose a cloud branch and pull request instead of editing on his PC, so `main` changes only when he merges.

## What the design asks of this phase

Section 10: "Range bars (§6.2): the per-symbol price step, bars built from ticks, the Ranges group in the menu (D10)", with the checks "Exact range bars against a hand-checked fixture, including a trade that jumps several ranges; the owner's check on Windows". Section 6.2 left one rule open: "The exact rule for a trade that jumps more than one range is fixed with golden tests in the range-bar phase (I8), before any code is merged."

## The rule, as fixed by the tests

The range of a time frame is its count times the symbol's price step: with a step of 0.5, `10r` is a range of 5.

1. A trade joins the open bar. The bar is complete as soon as its high minus its low **reaches** the range, and the next trade opens the next bar.
2. **A trade that jumps more than one range completes the bar it joins.** That bar is then taller than the range. No bar is made for prices that never traded, and no price is made up: open, high, low and close are always prices of real trades, and every trade is in exactly one bar, so volume and trade counts add up to the day's.
3. Bars are counted from the first trade a chart shows of each **trading day**, as tick bars are. So the same bars appear wherever a chart starts loading, and the last bar of a trading day can be shorter than the range. The trading day follows the Intraday settings (market time zone, sessions and Filtering).
4. A trade the spike filter (§7) leaves out counts in the volume and the trade count of the bar it falls in, never in its prices or its range.
5. A bar's time is the time of its first trade; its end is the time of its last trade.

The rule follows how the two products the owner named as models describe their range bars. AmiBroker's knowledge base article on range bars says that source data is consolidated into one bar until the range requirement is reached and then a new bar is started, so a range is a required minimum. TradingView's help page on range charts says that a bar is finished when its high minus its low reaches the range. Neither page says what it does with a jump; the rule here is the plain reading of both. The other common choice, filling a jump with made-up bars of exactly one range each, was not taken: it draws prices that never traded.

The hand-checked day (range 10) in `intraday_range.rs`:

| Trade | Price | Bar | High - low | |
|------:|------:|-----|-----------:|--|
| 0 | 100 | A | 0 | |
| 1 | 104 | A | 4 | |
| 2 | 97 | A | 7 | |
| 3 | 107 | A | 10 | complete: the range is reached exactly |
| 4 | 107 | B | 0 | |
| 5 | 109 | B | 2 | |
| 6 | 150 | B | 43 | complete: one trade jumps four ranges |
| 7 | 151 | C | 0 | |
| 8 | 120 | C | 31 | complete: a jump down of three ranges |
| 9 | 119 | D | 0 | |
| 10 | 125 | D | 6 | |
| 11 | 115 | D | 10 | complete |
| 12 | 116 | E | 0 | |
| 13 | 118 | E | 2 | the day ends; E is shorter than the range |

## What this changes

### For the user

- The time frame menu has a **Ranges** group after Days: 1, 10, 100 and 1000 ranges. "Add custom interval" takes ranges, from 1 to 10,000. A range entry can be starred onto the toolbar like any other.
- Range bars need the symbol's **price step**. It is shown, typed and saved inside the Ranges group, for the symbol of the chart. While none is stored, the four entries wait and say "Set the price step of BTCUSD first", and the field is filled with a suggestion: the most common price change of the newest stored day of trades. The user confirms it or types another.
- With a step stored, each entry says what it comes to: with 0.5, "10 ranges" reads "A bar is complete after a move of 5".
- A range chart is an intraday chart: it reads newest bars first and loads older ones on scrolling back, shows times to the second, and follows every phase I7 rule (drawings and indicators on the bars shown; the Scanner, Chart Patterns and alerts on daily data).
- A symbol with 1-minute bars only cannot show range bars; the entry says "needs ticks", as tick and second entries do.
- Changing the price step reads open intraday charts again.

### In the data

- Nothing is stored for range bars. They are built from the stored trades when a chart reads them, so a changed step or a changed setting needs no rebuild and no tick file or bar file is touched.
- The price step is one row per symbol in the database's `settings` table, key `intraday.priceStep.v1.<EXCHANGE>/<SYMBOL>`, value as exact decimal text (`0.5`). Up to eight decimals, as a stored price has. Nothing is rounded.

## How it is built

- [intraday_range.rs](../../src-tauri-shell/src/database/intraday_range.rs) (new): the rule as one pure function, `range_bar_starts`; the price step as exact decimal text (`parse_price_step`, `format_price_step`, `range_in_price_units`); the suggestion (`most_common_price_change`, `suggested_price_step`); reading and storing a step; and the two requests of the bridge. It names no market.
- [intraday_history.rs](../../src-tauri-shell/src/database/intraday_history.rs): a range time frame is read like a tick time frame. Tick bars and range bars now share one function that pages bars counted from the first trade of a trading day (`emit_counted_bars`); only how a day is cut into bars differs. A continuation of range bars also belongs to one price step, so a chart that paged with an old step reads again from the newest page. A range time frame without a stored step is refused with "<symbol> on <exchange> has no price step yet. Range bars need one."; a read never guesses a step. The request, the response bytes, the page size (4,096 bars) and the record limit (2,000,000 a request) are unchanged, and so is version 1 of the read.
- Two commands, `get_intraday_price_step` and `save_intraday_price_step` (in [intraday_settings_command.rs](../../src-tauri-shell/src/database/intraday_settings_command.rs), registered in `main.rs`), with the bridge methods `getIntradayPriceStep` and `saveIntradayPriceStep` in `src/platform/tauriDesktop.ts`. The step crosses as text.
- [chartTimeframeKind.ts](../../src/engine/chartTimeframeKind.ts): `r` is an intraday unit; `isTradeBuiltChartTimeframe` names ticks, seconds and ranges, whose times show seconds.
- [chartTimeFrameMenu.ts](../../src/features/charts/chartTimeFrameMenu.ts): the Ranges group, ranges as a custom unit, the price step in the availability rule, `readPriceStepText` and `chartRangeSizeText`, which multiplies in whole numbers so that 3 ranges of 0.1 read 0.3.
- [ChartTimeFrameMenu.tsx](../../src/components/ChartTimeFrameMenu.tsx) and [ChartHeader.tsx](../../src/components/ChartHeader.tsx): the price step row in the Ranges group, read while the menu is open and saved through the bridge.
- [chartIntradayBarsService.ts](../../src/features/charts/chartIntradayBarsService.ts): a missing price step on a chart reads "... Set it in the time frame menu, under Ranges."

No dependency is added.

## For the owner to know

1. **A bar can be taller than its range.** That is the rule for a jump (point 2 above). On a small range it is common: with BTCUSD's step of 0.5, `1r` closes a bar at almost every price change, and many of those bars are taller than 0.5. A useful range is larger, such as `100r` (50) or `1000r` (500).
2. **Range bars restart with each trading day.** The last bar of a day is cut short and the next day opens a new bar. Bars that run across days would need every earlier trade to be read before the first bar could be drawn.
3. **The suggestion is made in the time frame menu, not in the import dialog.** The design said "The tick import suggests the most common step in the file". It is worked out from the newest stored day of trades when the menu opens, so symbols imported before this phase get it too, and the import dialog is unchanged. Section 6.2 of the design now says so. It is a suggestion only: nothing is stored until Save.
4. **The suggestion is the most common price change, not always the smallest step.** For BTCUSD it should read 0.5, the step the design measured in the sample; this was not seen on screen. For a thinly traded day it can be larger than the true step; type the true one.
5. **A step is per symbol and per database**, under the exchange name the data was imported with.
6. **The newest bar is still forming** until its range is reached, like the newest bar of any time frame.
7. A trading day with more than 2,000,000 trades cannot be read at tick, second or range time frames yet (unchanged from phase I5).
8. Open point, unchanged from phase I2: "Filter weekends" hides the hours after midnight of a Friday night session.

## Tests

16 new Rust tests and 30 new screen tests; nine older expectations changed for the new group.

- `intraday_range.rs` (9): the hand-checked day; a trade that jumps several ranges; reached, not passed; a range of one unit; left-out trades; the bars do not depend on how far the day is read; the price step as exact text; the range in stored units; the suggestion.
- [intraday_history_tests.rs](../../src-tauri-shell/src/database/intraday_history_tests.rs) (7 new, 1 changed): two hand-checked days imported from CSV and read the way a chart reads them, bar by bar, for `10r`, `20r` and one bar a day; the same days with a market 5 hours 30 minutes ahead of UTC; pages of 1 to 7 bars join into the same bars, a continuation inside a day, a range of time, and the record limit stopping between two days; a continuation belongs to one price step; left-out trades in a range bar, with the filter on and off; the two price step requests; reading changes no file and no table.
- [rangeBarsIEOD01I8.test.ts](../../src/features/charts/__tests__/rangeBarsIEOD01I8.test.ts) (18): the time frame, its words, a saved workspace, the phase I7 rules; the Ranges group, a custom range and its star; what the stored data and the price step allow; the price step as text; the size of a range, exact; the chart's read, its messages and the reload after a step is saved.
- [chartRangesMenuIEOD01I8.test.tsx](../../src/components/__tests__/chartRangesMenuIEOD01I8.test.tsx) (8): the group and the price step row in each state.
- [intradayPriceStepBridge.test.ts](../../src/platform/__tests__/intradayPriceStepBridge.test.ts) (4): the two bridge methods send only the fields of the contract.

The project's screen tests run without a browser, so clicks and what is drawn are not driven by a test: the rules live in pure functions, which are tested, and the on-screen behaviour is the owner's Windows check.

## Checks (agent, cloud copy)

- `rustfmt --edition 2021 --check` on all 250 Rust files: PASS
- The intraday Rust modules with the new one, compiled outside the Tauri shell: `cargo test` PASS (197 passed, 5 ignored: four benchmarks and one 160 MB test, as before); `cargo clippy --all-targets -- -D warnings` PASS. The Tauri crate itself cannot be built in the cloud copy, so the two new command wrappers and their registration are first compiled by GitHub's workflows on the pull request.
- `npm run typecheck:renderer`: PASS
- `npm test`: PASS (395 files passed, 1 skipped; 3,138 tests passed, 1 skipped)
- `npm run build:renderer`: PASS
- `git diff --check`: PASS
- **Windows portable acceptance: not claimed.** No portable build was made and nothing here was seen on screen. GitHub's checks are not a Windows on-screen acceptance.

## Owner steps

1. Review the pull request and merge it when GitHub's checks pass.
2. Pull `main` and rebuild the portable build.
3. On Windows, open BTCUSD in the test database, open the time frame menu and look for the Ranges group: the price step field should suggest 0.5. Save it, then choose 100 ranges or 1000 ranges.
4. Check that a range chart draws, loads older bars on scrolling back, and that changing the price step redraws it.
5. `D`, `W`, `M`, `Q` and `Y` charts and the time-based intraday charts should look as before.
