# Volume on the intraday chart of an index, from its nearest future — 31 December 2026 IST

The owner on 31 December: "We are missing volume on Index chart in TickAnvil broker data API. On spot Index.", and after the finding below: "I would like to implement directly on GitHub branch as draft." On the branch `claude/index-futures-volume`, from `main @ 8e999de` (pull request 474 included). Written in the cloud. **Merged as [PR #476](https://github.com/dhamnaik-lab/TickAnvil/pull/476) (`main @ a6b21336`) on 1 January 2027, 02:07 IST. Built and tested in the application with made-up prices before it. The volume of Definedge was compared after it: live and past count the same.**

## Why the volume is missing

It is no fault. Nobody trades an index, so it has no volume of its own, and Definedge sends 0. The Definedge plugin hands over "no volume" for an index, live and past, and that of DhamTaHub-X does so for a volume of 0. (Corrected on 1 January 2027: this record said that no broker sends one. FYERS does in its history, see [below](#which-broker-has-a-volume-of-an-index-1-january-2027).) So the volume bars were empty, and VWAP, AVWAP and VWMA had no value.

## What is different

- **An intraday chart of an index shows the volume of its nearest future,** bar by bar, in seconds, minutes and hours: `NIFTY`, `BANKNIFTY`, `FINNIFTY` and `MIDCPNIFTY` from `NFO`, `SENSEX` and the others of `BSE_INDEX` from `BFO`. The four of NSE also under the exchange name `NSE`, as an import from AmiBroker can have them.
- **The chart says whose volume it is:** "Vol (JAN FUT)" in the legend, with the whole name in its tooltip, and "V (JAN FUT)" in the floating data panel. Without a future, the tooltip says how to get one.
- **It moves with the live prices,** when the future is in the live watchlist too.
- **VWAP, AVWAP, VWMA and the other volume indicators work on such a chart.** They join the price of the index with the volume of the future, so they are close to those of the future, and not the same.
- **A switch:** Chart Settings, "Volume of an index (all charts)", "Intraday: show the volume of its nearest future". On by default. As the switch for bar compression, it is kept with OK only, and then works at once on open charts.

## Rules

1. **Nothing is stored.** The volume is joined to the bars that a chart holds. The files of the index and of the future stay as they are.
2. **The nearest contract of each day.** On its last day it still counts, from the next day on the one after it. A contract that ends later than the market's contracts can be apart is not taken for the nearest one (35 days for NSE and BSE).
3. **One day, one kind of volume.** A day on which the index has a volume of its own, such as an imported one, keeps it.
4. **Only bars that begin at the same moment go together.** Nothing is estimated. A bar in which the future was not traded has the volume 0.
5. **Only the exact name,** `NIFTY-25JAN2027-FUT` for `NIFTY`.
6. **No market is named or assumed in the code of the charts.** See the next section.
7. **A read that fails** leaves the prices, and the volume that the chart has already.

## Any market, by its plugin

The owner on the same day: "we trying to make this app all data type not only hard coded NSE BSE". The first commit named no market in the code of the charts, but it assumed two things of India: contracts at most 35 days apart, and futures with the name of their index. Both are said by the exchange profile of a market plugin now, in `indexFutures`:

| Field | Meaning | NSE and BSE | Example for another market |
| --- | --- | --- | --- |
| `exchange` | Who has the futures | `NFO`, `BFO` | `CME` |
| `onlySymbols` | Which symbols of the exchange name are indices, when not all are | Four for `NSE` | Left out |
| `underlyings` | The futures' own name, where it is another one | Left out | `{ SPX: 'ES' }` |
| `mostDaysAhead` | The most days between two contracts | 35, monthly | 98, quarterly |

A market whose profile has no `indexFutures` is not touched, and nothing more is read for it. No such plugin for another market exists yet; the example is a test. The contract has to be named as the application names every contract, `ES-19MAR2027-FUT`, and it needs a last day: a future without one, as in crypto, does not count.

## To know

- **The future has to be in the database.** Add the three `NIFTY` futures in the Symbol Manager to the live watchlist at once: the chart then goes from one to the next by itself. They count for the 500 symbols of Definedge.
- **Older volume begins with the contracts that are stored.** Definedge gives a future only from the day after the contract before it ended (plugin 0.5.1), so the January contract begins on 30 December 2026.
- **Units or lots:** Definedge does not document what the volume of `NFO` counts. By the comparison of 1 January 2027 below it is units, live and past. It is shown as it comes.
- **In the last days of a contract** much of the trading is in the next one already, so the volume falls before the change.
- **Seconds:** a second without a price of the index has no bar, and the volume of the future in it is not shown.

## Not part of it

- **Renko from every price** (charts in seconds and ticks), and charts in ticks and ranges. Their bars have times of their own. Renko made of minute bars has the volume.
- **Daily and longer charts.** With an official daily file they show the volume of NSE's own index file, which counts shares, and not contracts.
- **The Scanner, alerts and the Backtester.** They read the stored bars, so a volume rule still finds none for an index.

## Files

- New `src/features/charts/indexFuturesVolume.ts`: the rules, the reads, and the list of contracts.
- `src/features/charts/chartIntradayBarsService.ts`: first, older, newest and live bars take the volume.
- `src/plugins/types.ts`, `src/plugins/india-ca/exchangeProfiles.ts`: `indexFutures`, all that is Indian about it.
- `src/engine/types.ts`: `volumeFrom` of a bar. `src/features/charts/chartTypeTransformService.ts`: Renko bricks keep it.
- `src/components/ChartPriceLegendOverlay.tsx`, `src/features/charts/crosshairDataPanel.ts`: the name.
- `src/features/app/uiPreferences.ts`, `src/components/ChartSettingsDialog.tsx`, `src/store/chartStore.ts`, `src/RootApp.tsx`: the switch.
- `src/features/dataSource/pastPrices.ts`: past prices of a future have the chart of its index read again.
- Tests: new `src/features/charts/__tests__/indexFuturesVolume.test.ts`; changed `ChartPriceLegendOverlay.test.tsx`, `pastPrices.test.ts`, `uiPreferences.test.ts`, and `BarCompressionCandleBatch.test.ts`, because both switches for all charts are kept in one write now (`saveForAllCharts`): of two at the same time, one could be lost.
- No Rust file, no plugin of a broker, and nothing in a database.

## Three corrections of 1 January 2027

A review of the draft found two faults of a chart that follows a running feed, and one after an edit. Each was reproduced in a test first. The owner: "Fix findings 2 and 3 with tests, merge main, push the draft", and then "Fix finding 4".

1. **The switch turned off while a feed ran.** The newest bars kept the volume and the name of the future, also after later prices and saves. The chart read its bars again without it, but the last live answer, up to 1.5 seconds old, was put on top with it, and rule 7 kept it from then on. Now such an answer is dropped when the charts read again, and an answer of the feed or a read of the future that is still out when the switch is turned off brings no volume.
2. **The newest bar fell to 0 after a save.** When the saved bars had the newest minute of the index and not yet that of the future, the 0 took the place of the volume on the chart until the next price. Now a 0 of the same future does not replace a volume that the chart has for that bar. A saved volume above 0 still counts, also a smaller one.

3. **An edit of the future did not reach the chart of its index.** After a commit in the Quotations Editor (#483) on a future, or its deletion in the Symbol Manager, only the charts of the future read their bars again. An open chart of its index does so now too, and goes to its newest bars, as the chart of the future itself does. With the switch off, and for a share or another index, nothing is read.

Tests: seven new ones in `indexFuturesVolume.test.ts`. Six of them fail without the corrections; the seventh guards that the other charts are left alone.

Checks after the third correction: PASS: the type check and all renderer tests, 7,918 passed, 1 skipped (`renkoLive.test.ts` was run by itself, because it runs over its 5 seconds under load).

Checks after the first two, on the owner's PC, with `main @ de8a6fa1` merged in: PASS: the type check; all renderer tests, 7,914 of 7,915 passed at once (1 skipped), and the last one, in `renkoLive.test.ts`, ran over its 5 seconds under load and passed when run again without the load (25 of 25). Not run here: the renderer build (the check on GitHub does it), Rust (no Rust file is changed by this branch), and anything in the application.

## Checks (cloud, 31 December, before the corrections)

- PASS: `npm run typecheck:renderer` and `vite build`.
- PASS: all renderer tests on this branch with pull request 474: 7,287 passed, 1 skipped. Three of them are a made-up US market with quarterly futures under another name.
- Not run: Rust (no Rust file is changed), and anything in the Windows application or with the real account.
- Not measured: the time it takes. A chart of an index asks the feed for two symbols in place of one, and reads the list of contracts once a minute at most.

## Seen in the application, 1 January 2027

Build `20270101.012939` from `34f9b677`, 01:46 to 02:01 IST. The market was closed. So the test used a copy of "Intraday Database Test", a test profile, and a test broker plugin with made-up prices of `NIFTY`, `BANKNIFTY`, `SENSEX` and their January futures, one a second. The plugin is no part of the repository.

- PASS: points 1, 2 and 4 to 8 of the list below. Four minutes compared had the same volume on the chart of the index and on that of the future. The edited minute (600 to 30,000) was on both after the commit. After the switch was turned off, no bar had a volume, also not 80 seconds later. VWAP has a line.
- Eight charts of an index: 32 percent of one processor core, and 27 percent with the switch off, one reading of 25 seconds each. A real feed sends more prices than one a second.
- Point 3, units or lots, was not part of this test. See the next section. Not seen by itself: the newest bar that fell to 0 after a save; the automated test covers it.
- The files of the real database and the real profile did not change.

## Units or lots: the volume of Definedge, 1 January 2027

Read from the owner's database while Definedge was connected, without a change to it. Live is the sum of the stored ticks of a minute, past the sum of Definedge's own 1-second bars of the same minute.

| Future | Minutes | Live | Past |
| --- | --- | --- | --- |
| `NFO:NIFTY-25JAN2027-FUT` | 10:22 on 1 January | 8,645 | 8,645 |
| `NFO:BANKNIFTY-25JAN2027-FUT` | 10:22 on 1 January | 420 | 420 |
| `MCX:CRUDEOIL-19JAN2027-FUT` | 348 on 31 December | 10,908 | 10,908 |
| `MCX:GOLDM-05JAN2027-FUT` | 342 on 31 December | 12,444 | 12,430 |
| `MCX:GOLD-05FEB2027-FUT` | 288 on 31 December | 3,016 | 3,011 |

- **`NFO` counts units.** 8,645 is 133 lots of 65, and 420 is 14 lots of 30. So there is no step where live and past minutes meet. It was one full minute of each future, the only one that had both.
- **`MCX` seems to count lots:** minutes of 20 or 45 of crude oil are too few for barrels, with 100 in a lot. That is inferred. Live and past agree there too, but single minutes can differ by a few trades at their edges.
- **The first minute after Connect** is a part of a minute live: 780 of 1,170 for `NIFTY` at 10:21. The app took the whole one of the past in its place, as it should.
- **Not compared:** `BFO`. The database has no `SENSEX` future.

## Which broker has a volume of an index, 1 January 2027

The owner asked how DhamTaHub-X gets a volume for a spot index. It makes none: it passes on what the broker sends. Read in its code and in the files it stored, and nothing was changed there.

| Broker | Live | Past |
| --- | --- | --- |
| Definedge | No | No: 0 in all 37,549 stored minutes of `NIFTY`, 28 July to 24 December 2026 |
| FYERS | No, [as its staff said](https://fyers.in/community/t/index-volume-in-tickbytick-feed/13638) in January 2026 | Yes, [from 1 July 2025 on](https://fyers.in/community/t/apiv3-historical-data-doesnt-return-volume-column-data/22762) |
| Upstox | No, its message for an index has no such field | Not known |
| Dhan | Not known | Not known |

- **What the volume of FYERS counts:** [the shares traded of the companies in the index](https://fyers.in/community/t/volume-now-available-on-index-charts/12231), and not contracts. The minutes of `NIFTY` of 21 and 22 December add up to 96 percent of NSE's own volume of the day.
- **The older files of the owner** (`IEOD DATABASE`, a volume of `NIFTY` up to 1 October 2026) have it from FYERS: 86,002 of 86,043 minutes are the same as in the stored data of FYERS. Imported here, such a day keeps its own volume, by rule 3.
- **Decision of the owner:** "Keep the future's". FYERS is not added. It has no live volume of an index, so by rule 3 the newest bars of a day would show 0 until its history is read again.

## Points that were tried

All eight are done: point 3 as above, the others with made-up prices. The list:

A portable build, and then on a trading day, with `NIFTY` and its futures in the live watchlist:

1. The 1m and 5m chart of `NSE_INDEX:NIFTY`: volume bars, "Vol (JAN FUT)", and the newest bar grows.
2. The same minutes on the chart of `NFO:NIFTY-25JAN2027-FUT`: the same numbers.
3. **Units or lots:** one full minute seen live, and the same minute after a restart. The numbers have to agree.
4. The switch off and on, each with OK, and once with Cancel. A chart of a share is as before.
5. `BANKNIFTY` and `SENSEX`.
6. Eight charts of an index at once: still smooth.
7. The switch off with OK while prices come in: every bar loses the volume, the newest ones too, and it does not come back with the next save.
8. With the feed ended, change the volume of one minute of the future in the Quotations Editor while a chart of its index is open: the chart shows the new number after the commit. Put the old number back afterwards.

**Recovery:** turn the switch off, or revert the commit. Nothing in a database has to be put back. **Backup:** none for the first part, the backup script runs on Windows only; the branch holds the code of before. For the corrections: `backups/pre_opencode_changes_20270101_011312_pr476_live_fixes` and `backups/pre_opencode_changes_20270101_012120_pr476_future_edit_reload`.
