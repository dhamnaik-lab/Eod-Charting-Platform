# The whole of `main @ 8688dc35` in the application: 2 January 2027 IST

Build `20270102.152605`, `release\tauri-portable-win\TickAnvil Portable`, EXE SHA-256 `60EC231CC69D39F63750977D106155EFF3B21DC6B54D791D9BFA3A3DB3813182`. It holds the eight decoupling pull requests (#496, #497, #498, #500 to #504) together with #505 and #506. Tested 15:47 to 16:10 IST on copies of `EOD DATABASE`, `Intraday Database Test` and the profile, on the owner's word "Test on copies". Driven through a local debugging port. The [first test](2027-01-02_IST_CORE_DECOUPLING_APP_TEST.md) was made before the merge.

**Result: nothing was found that the merge broke.** The Rust code is the same as in the build of the first test (`d5a5081e`); only the chart files of #505 and #506 came in since then. So this test looks mainly at those, and repeats the others in short.

| Point | Result | What was seen |
| --- | --- | --- |
| 5m sheet and D sheet, slow and quick changes | PASS | Each picture is the same as before, pixel for pixel |
| Candles and Heikin Ashi on 5m | PASS | The same |
| Delete of the D sheet | PASS | The sheet next to it shows its 5m candles |
| "+" on a 5m Renko chart | PASS | Candles; the Renko sheet is the same after the return |
| A line, a click on the shown sheet, Undo | PASS | The line goes |
| Price scale by hand, then another symbol | PASS | The scale is not used on the other symbol |
| 5s, 1m, 1h left for D while they are read | PASS | The bars are read again after the return, no "Loading" |
| Compare symbol | PASS | Its line is there after every change of sheet, on 5m and on D |
| Quick clicks on two time frames | PASS | 35 of 35 in one chart, 12 of 12 in a tab with four charts, 12 of 12 in `EOD DATABASE` |
| Close and start | PASS | The tab, its sheets and the compare line come back the same |
| Daily download in the window, 28 December to 1 January | PASS | 44,775 rows, as in the first test; 28 and 31 December of NSE "partial", as then |
| Scans and backtests of NSE, symbol lists, search, gaps, chart data | PASS | The same answers as build `20270102.102224` (before the eight) on the same copy. Only the text of the refusal of a made-up filter differs |
| Scans of BSE, Market Movers | PASS | Ran to the end; not compared with the older build |
| Backtester window | PASS | Golden Cross with market filter: NSE_INDEX and NIFTY filled in, amounts in rupees |
| Import and undo of a made-up NSE, BSE and NASDAQ symbol | AS KNOWN | The prices go, the empty symbol stays. Corrected on draft #510 |

## Found, and older than this work

1. A time frame chosen, and another sheet chosen within about 10 ms, before the answer comes (5 to 7 ms here): the time frame goes to the other sheet. `timeframeGate.ts` looks at the chart, symbol and database, not at the sheet. A hand is not that quick.
2. After Delete of the sheet "2" of three, a new sheet is called "3" too, so two sheets have one name (`SheetTabs.tsx:136`, number of sheets plus one).

Not a fault: the zoom goes along from sheet to sheet, on purpose.

## Not tested

Live prices (no feed in the test profile). Corporate Actions, official watchlists and the interrupted download were not repeated; the Rust code is unchanged since they passed.

## The owner's files

Size and time of 82,511 files, and SHA-256 of 398 of them, before and after: no difference in `EOD DATABASE`, `Intraday Database Test`, `New Database`, the profile with its log, and the broker folder.

## Left on the PC

In `tmp\fixtures\main-whole-app-test\`: the copies in `NEW` (4.88 GB), which go on the owner's word, and the pictures and results in `evidence`, which stay.
