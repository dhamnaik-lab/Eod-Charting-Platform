# Scanner: remaining work plan and feature research — 24 December 2026 IST

**Status:** the owner chose on 24 December 2026 to build the intraday and live scanner first (section 1a). The other steps wait for approval.
**Baseline:** `main @ a6d1a1d3`.
**Project path:** `E:\TA Projects\EOD Charting Platform`.
**Based on:** the Scanner audit of 22 December 2026 (its roadmap has phases 1 to 11), the current code, and a web study of more than 15 scanner products, Indian market rules, data sources and scan methods.

## 1. Short answer

- Phases 1 to 4 and 9 are done. Phases 5 to 8, 10 and 11 are not started.
- **Do first:** finish the Warnings tab, then fix scan speed after the daily update (5a). Since the background refresh (PR #339), a Daily Scan started right after an update can fall back to the slow scanner.
- **Best value next:** price and turnover filters, column sort and CSV export (6a), then a "new, still there, dropped" list (6b). The first group is standard in other products. The second is rare.
- **Main change from the audit:** phase 5 is split. The small speed fixes come first. The larger ones wait until each step of a scan has been timed.

## 1a. Owner's decisions, 24 December 2026

- **Intraday and live scanning come first** (phases 7, 8 and 10). Real tests follow when a broker is connected. Until then they are tested with made-up data and the replay feed.
- **NSE and BSE website terms are not a planning issue.** Bhavcopy and Corporate Actions are for the owner's personal use and stay in plugins. Extra NSE and BSE files are normal plugin work.

The live scanner is built in small parts:

| Part | What it does | State |
| --- | --- | --- |
| 7a | Scan stored 5 and 15 minute bars in Rust: nine rules, closed bars only | Built, see the change record |
| 10a | Scan again each time the live feed saves its ticks; show new and withdrawn results | Built on the replay feed, see the change record |
| 7b | Scanner window: choose rules and time frame, results, Show on chart | Merged (PR #355) and tested in the application with a replay, see the [change record](../changes/2026-12-24_IST_SCN_INTRADAY_WINDOW.md) |
| 8 | Alerts from these results, saved so that a restart does not repeat them | Merged (PR #356) and tested in the application with a replay, see the [change record](../changes/2026-12-24_IST_SCN_INTRADAY_ALERTS.md) |
| 7c | The existing candle and custom signal rules on intraday bars, in three steps | Step 1, candles: merged (PR #366), see the [change record](../changes/2026-12-25_IST_SCN_INTRADAY_CANDLES.md). Step 2, ready-made signals, with free time frames from 1m to 4h: merged (PR #369), see the [change record](../changes/2026-12-25_IST_SCN_INTRADAY_SIGNALS_TIME_FRAMES.md). Step 3, own signal rules: merged (PR #373), see the [design](2026-12-25_IST_SCN_OWN_SIGNAL_RULES_DESIGN.md) and the [change record](../changes/2026-12-25_IST_SCN_OWN_SIGNAL_RULES.md) |
| 10b | Results on the bar that is still forming; load tests at 500 and 2,000 symbols | Later |
| 9b | Chart that moves with the ticks | Later |
| 11 | First broker feed | Needs decision 6 |

## 2. Order of work

This is the order for the daily scanner. The intraday and live parts above come before it.

Each row is one small pull request unless it says otherwise. S, M and L are the size of the change.

| Order | Step | Goal | Size | Risk | Needs |
| --- | --- | --- | --- | --- | --- |
| 1 | 0a | Merge the Warnings tab | S | Low | Your Windows check |
| 2 | 0b | Small known faults | S | Low | Decision 5 |
| 3 | 5a | One old file no longer slows the whole scan; live progress; step times (both parts merged) | M | Medium | — |
| 4 | 6a | Sort, CSV export, one-line run summary (part one, merged); price and turnover filters (part two, next) | M | Low | Decisions 2 and 3 |
| 5 | 6b | New, still there, dropped, days on list; later-stage alerts (2 pull requests) | M | Medium | 6a |
| 6 | 5b | Larger speed work, chosen from the 5a times (2 pull requests) | M to L | Medium | 5a |
| 7 | 5c | Three faults that give no message today | S | Low | — |
| 8 | 6c | Strength rank and strength line against an index | M | Low | 5b, decision 4 |
| 9 | 6d | Scan by itself after the daily update | S to M | Medium | 5a, 6b |
| 10 | 6e | India filters in the plugin: delivery, surveillance, price band | L | Medium | — |
| 11 | 6f | Rule builder without formulas; weekly conditions; "why no match?" | L | Medium | 6a |
| 12 | 6g | Honest hit rate | M | Medium | 6b |

Steps 1 to 5 give most of the daily benefit. You can stop after any step and the Scanner still works.

## 3. The steps in detail

### 0a. Warnings tab

Ready on branch `claude/scanner-warnings-tab` (`b83dbc4b`), only on this PC. A trial merge with the current `main` has no conflict. It still needs its two Windows checks, listed in its change record.

### 0b. Small known faults

| Fault | What the code shows | Plan |
| --- | --- | --- |
| Cup handles far past the rim (GRANDOAK) | `findCupHandleOfAnyLength` in `setups.ts` limits how far a handle may fall, but not how far it may rise above the rim | Add one limit in TypeScript and Rust, raise the pattern ruleset version, add shared test cases (decision 5) |
| Quality score differs between the card and the chart | Seen on screen, cause not known | Find the cause first |
| One Rust test fails on a Windows PC | It creates a folder named `CON`, which Windows refuses | Change the test only |
| `HANDOFF.md` lists Windows checks as open for phases 2 to 4 | The main Scanner chat reports they passed | Record the results |

### 5a. Fast after the daily update

**State, 25 December 2026:** the owner approved two parts. Part one is merged (PR #378), see the [change record](../changes/2026-12-25_IST_SCN_OUT_OF_DATE_PRICES.md). It calculates out-of-date symbols in Rust instead of setting them aside, because right after an update almost every symbol is out of date; so "wait for the refresh" became one line of information. Part two, N-12, the step times and the worker measurement, is merged (PR #381), see its [change record](../changes/2026-12-25_IST_SCN_PROGRESS_AND_STEP_TIMES.md).

- **N-10, now urgent.** If one adjusted price file is out of date, the whole native scan is refused and everything runs in TypeScript. The change record of PR #339 says the same. On 16 December a full NSE scan in TypeScript took 13 to 15 minutes; a native scan of all chart patterns took 188 seconds on 23 December, on a database copy. **Change:** set aside only the out-of-date symbols, scan the rest natively, and name the ones left out under "Needs attention". During a refresh, offer "wait for the refresh".
- **N-12.** With two or more workers, progress is sent only after all of them finish (`scan.rs`). **Change:** workers add to one counter, and the window is updated 5 to 10 times a second.
- **Workers.** A scan uses 2 workers. Up to 4 are already allowed, and this PC has 4 cores. **Change:** time 1, 2 and 4 workers, then choose the default.
- **Step times.** Show the time for reading, rules, scoring and alerts, so that 5b is based on facts.

**Done when:** a scan with one old file stays native and names it; the count moves during a run; results are the same with 1, 2 and 4 workers.

### 6a. Cleaner results

**State, 26 December 2026:** the owner approved two parts. Part one is merged (PR #384): sort, CSV export, the summary line and the removal of the priority badge, see the [change record](../changes/2026-12-25_IST_SCN_RESULTS_SORT_CSV_SUMMARY.md). It was tested in the application on 26 December 2026 and passed, with three faults; their [fixes](../changes/2026-12-26_IST_SCN_RESULTS_APP_TEST_FIXES.md) are built and wait for the owner's word to commit. Part two, next and with an approved design, is the price and turnover filters with their columns, and hiding symbols that are on a watchlist. The owner decided: the filters apply to every scan shown in Results, the turnover choices are 1, 5, 10 and 20 crore and an own value, and the file goes to the Downloads folder without a dialog.

- **Minimum price and minimum average turnover (20 days).** Off by default. They only hide results, so alerts and the scan cache still see everything. The design in `E:\TA Projects\outputs\EOD_DAILY_SCAN_MIN_PRICE_VOLUME_FILTER_PROMPT_2026-12-17.md` still fits. Turnover here is close × volume, so call it approximate.
- **Sort by any column** on every scan. Keep the same order in the table, the cards and the export.
- **CSV export** with the scan date, data date, price basis, rules and filters at the top.
- **One-line summary**, for example: "3,522 scanned, 41 matched, 2 skipped, data of 23 Dec". No product in the study was found to list skipped symbols with reasons.
- **"Hide what is already on my watchlist."**
- Remove the High and Medium priority badge or give it a meaning (S-08).

**Done when:** with filters off the results are identical to today; the CSV reads back with the same rows and order.

### 6b. What changed since the last scan

- Three groups: **new**, **still there**, **dropped**, plus **days on the list**. Of the ten global products studied, only TrendSpider and thinkorswim clearly show both new and dropped, and no "days on the list" column was found.
- Rules to fix in the design:
  - Compare with the last finished scan of an **earlier trading day**.
  - A different rule, symbol list or price basis starts a new comparison.
  - A skipped or out-of-date symbol is "not checked", never "dropped".
  - An unchanged list says "no change".
- **Second pull request, later-stage alerts (N-04, DS-2).** Remember open breakouts, so that Retest, Target Reached and Failed can fire on a Daily Scan. Today they need a historical search.
- Show overlapping patterns of one symbol together, and keep two different patterns apart (S-10).

**Done when:** the lists are correct after a restart, after a skipped day and after a cancelled scan.

### 5b. Larger speed work

Choose from the 5a times. Candidates, in the order I expect them to help:

**Measured, 26 December 2026,** in the application, build `20261225.210651`, on the owner's actual database: a Daily Scan of 500 symbols (watchlist "NSE Index - NIFTY 500"), all chart patterns, 4 workers. "Time 32s: reading 1s, rules 2s, scoring 29s, alerts <1s." Scoring is 29 of the 32 seconds, so candidate 1 comes first. The scan cache was not used in this run, because alert rules are on; that is candidate 2. A whole exchange is not measured yet.

1. **Score in the native scan (N-13).** Today the window reads symbols again one by one after the scan.
2. **Keep the scan cache when alerts are on (DS-3).** One enabled alert turns the cache off.
3. **Split mixed runs (N-11).** Run the native rules natively and only the rest in TypeScript. A split also helps with the limit of 120 rules for one native run.
4. **A small summary per symbol** (last date, close, 52-week high and low, average volume), to reject most symbols before the slow pattern search.
5. **Shared indicators once.** Calculate SMA 50 once per symbol, not once per rule.

**Not advised now:** memory-mapping thousands of small files. In the ripgrep test it took 1.6 s against 0.33 s for normal reads. SIMD can also change the last digits, which would break the match with TypeScript.

### 5c. Faults that give no message

- A plugin scanner that fails is ignored silently (N-19). Give one warning line.
- A tick file whose volume column is a running total is read as trade sizes (N-16). Warn when the values only rise.
- A price or line alert does not know about a later split (N-17). Store the price basis and warn after an approved action.

### 6c. Strength against the market

Two separate features. Do not mix their names.

- **Strength rank, 1 to 99.** Returns over 3, 6, 9 and 12 months with weights 40/20/20/20, ranked against all rated symbols. Measure by calendar date, not by bar count. Under 252 sessions: "not rated, new listing". Show the date and the number of symbols beside the rank.
- **Strength line.** Close divided by the index, with a flag when the line makes a one-year high before the price does.
- **Do not call it "IBD RS Rating".** That formula is not published; the 40/20/20/20 recipe is a public guess at it.
- The maths belongs in the core. The default Nifty index and the sector lists belong in the India plugin. Sector rank follows as a later pull request.

Why this comes before more patterns: published studies, and working papers on India, support momentum and nearness to the 52-week high. No peer-reviewed test of VCP or cup and handle was found.

### 6d. Scan after the daily update

Start the saved Daily Scan when the quotation update **and** the adjusted refresh have finished, then show one line: "12 new, 30 still there, 5 dropped". Off by default. Never scan a half-imported day. After several missed days, give one summary, not hundreds of alerts.

### 6e. India filters (plugin only)

| Data | NSE file | Use | Trap |
| --- | --- | --- | --- |
| Delivery quantity and % | `sec_bhavdata_full` | High delivery, delivery spike | BE and BZ rows show "-": missing, not zero |
| ASM, GSM, ESM stage | `REG1_IND` | Badge, hide | 100 means "not applicable"; 0 is a real stage |
| F&O ban | `fo_secban` | Badge | Changes daily |
| Price band | `sec_list` | Hide 2% and 5% stocks from "tight range" scans | The band itself makes the range small |
| Industry | Nifty 500 list | Sector rank | Membership changes |

- The database already has delivery columns, but no import fills them.
- Store every list with its date. Today's list must never be used for an old scan date.
- **Short sessions.** The Muhurat bar of 8 November 2026 can give false NR7, inside bar and low-volume matches. The plugin calendar lists recent special days, but not which ones were short. Add that mark, then let these rules skip the short ones. A Budget day is a normal full bar.
- **Closing auction.** From 3 August 2026, F&O stocks close at an auction price; the rules changed again on 7 December. A bar built from ticks can differ from the official close, so official bars stay first in scans.

### 6f. Rule builder

- Start with one level: "all of these" or "any of these". Add nested groups later, only if needed.
- Weekly conditions use the last **finished** week, so a match does not disappear on Friday.
- **"Why no match?"** For one symbol, show each condition with its real value. A match that is missing without a reason costs trust; users of other tools have complained about it.
- Save and share rules as a file.

### 6g. Honest hit rate

- Under 30 cases: show the count and "too few to judge", with no percentage.
- From 30: show the percentage with its range. 18 of 30 is 60%, but the true rate could be 42% to 75%.
- Always show the result of all stocks on the same dates beside it.
- Say that delisted stocks are missing, if they are. One 2026 study of Indian small caps found that leaving out past members overstated returns by almost 5 points a year.

### 7 and 8. Intraday scans

The audit's design stands: stored 1-minute bars grouped to 5 and 15 minutes, closed bars only, off by default.

- First set: opening range breakout, VWAP, previous-day high or low, intraday high or low, volume spike.
- Phase 8 adds alerts, Show on chart, and a daily trend with an intraday trigger.
- One addition from the research: name an alert by the date and time its signal **began**, so that the same signal is not sent again every day.

### 9b, 10 and 11. Live

- **First feed: Upstox** is the best fit on paper. Its documents state free market data, a one-year read-only sign-in that covers the live stream, and local storage for private use.
- **Second choice: Zerodha Kite Connect**, ₹500 a month, with an official Rust library, but a daily login and no clear written answer on local storage.
- No standard broker stream was found that promises every trade. Name such a feed "snapshot", and take volume from the running total. The feed contract of phase 9 already has `RunningTotalsV1` and an optional sequence number, so it fits.
- Missed time is filled from the broker's 1-minute history, not from ticks. The contract may need a small addition for that.
- Keep the app free of order functions. Placing orders would bring in the static IP and algo rules.

## 4. What other products have

| Feature | Common elsewhere? | Our Scanner | Step |
| --- | --- | --- | --- |
| Price and turnover filters | Yes | Only in Market Movers | 6a |
| Choose and sort columns | Yes | No | 6a |
| CSV export | Yes, often paid | No | 6a |
| Save to watchlist, chart cards | Yes | Yes | — |
| Scan again by itself | Yes | No | 6d |
| All or any rules without code | Yes | No | 6f |
| Weekly and monthly conditions | Yes | No | 6f |
| Strength rank | In the growth-stock tools | No | 6c |
| New, still there, dropped | Rare | No | 6b |
| Days on the list | Not found | No | 6b |
| Skipped symbols with reasons | Not found | Yes, better with 0a | 0a, 6a |
| Delivery, surveillance and futures filters | Some Indian tools | No | 6e |

"Not found" means the study did not find it. It does not prove that no product has it.

## 5. Decisions for the owner

| No. | Decision | Recommendation |
| --- | --- | --- |
| 1 | Is the order in section 2 right for the daily scanner? | Yes. Approve one step at a time |
| 2 | Should the filters hide results, or skip symbols before the scan? | Hide results. No alert is lost |
| 3 | Which turnover choices? | ₹1, 5, 10 and 20 crore, and your own value. No standard exists; public examples use 5 to 20 crore |
| 4 | Which index for the strength line? | A setting, with Nifty 500 as the plugin's default |
| 5 | How far may a cup handle close above the rim? | 2%. No published rule was found, so this is our own choice |
| 6 | Which broker feed? | Decide only before phase 11. Get the broker's written answer on storage and personal use |

## 6. Not advised

- One combined "best stock" score. It hides its reasons and reads like advice.
- Chart patterns on 1-minute or tick bars.
- Refresh every few seconds on end-of-day data.
- Filling missing minutes to get more matches.
- Copying another product's rating name or claiming its formula.

## 7. Rules for every step

- Design first, then your approval, then a backup, then a small pull request.
- TypeScript and Rust must give the same results on shared test cases. In rules, use only + − × ÷ and square root where possible.
- India-only features stay in the plugin.
- Price files are never changed by a scan.
- New options are off by default, and old saved settings must still load.
- Test on a copy of a database, never on `EOD DATABASE` or `Intraday Database Test`.

## 8. How sure is this?

| Part | Basis |
| --- | --- |
| State of our Scanner | Read in the code at the baseline. Scan times come from earlier records and the main Scanner chat, and were not measured again |
| Product features | Official help pages where they opened. MarketSurge and user opinions are weak |
| Indian market rules | Mostly brokers, news and search extracts. NSE pages did not open. **Read the official circular before coding any rule** |
| Broker facts | Documents only. Nothing was tested and no account was made |

## 9. Main sources

All were read on 24 December 2026. Many official pages carry no date.

- **What changed since the last scan:** [TrendSpider Market Scanner](https://help.trendspider.com/kb/scanner/market-scanner), [thinkorswim Stock Hacker](https://toslc.thinkorswim.com/center/howToTos/thinkManual/Scan/Stock-Hacker)
- **Sort, export and local scanning:** [AmiBroker Exploration](https://amibroker.com/guide/h_exploration.html), [TradingView Screener](https://www.tradingview.com/support/solutions/43000718866), [Finviz Elite](https://finviz.com/help/elite)
- **Rules without code:** [TC2000 conditions](https://help.tc2000.com/m/69401/l/861691-how-to-use-the-condition-editor), [StockCharts scans](https://help.stockcharts.com/scanning-and-alerts/technical-scans/advanced-scan-workbench)
- **Strength:** [StockCharts SCTR](https://chartschool.stockcharts.com/table-of-contents/technical-indicators-and-overlays/technical-indicators/stockcharts-technical-rank-sctr), [public 40/20/20/20 version](https://www.tradingview.com/script/pziQwiT2), [NSE momentum score, explained](https://freefincal.com/nifty200-momentum-30-index-a-new-strategy-index-from-the-nse/)
- **Indian scanners:** [Chartink FAQ](https://chartink.com/articles/scanner/stock-screener-faq), [Chartink backtest limits](https://chartink.com/articles/backtest/backtest-results-faq), [StockEdge scans](https://blog.stockedge.com/how-to-find-stocks-with-stockedge-scans/)
- **Closing auction:** [Zerodha support](https://support.zerodha.com/category/trading-and-markets/trading-faqs/general/articles/closing-auction-session), [October 2026 revision](https://www.corplawupdates.in/updates/sebi-closing-auction-session-final-framework-cas-october-2026-2)
- **NSE file fields:** [bhavcopy field guide](https://bharathshiksha.com/articles/122-bhavcopy-every-field-explained.html), [report catalogue](https://nikhilsuthar.github.io/indian-market-data/data-catalog.html)
- **Feeds:** [Upstox read-only token](https://upstox.com/developer/api-documentation/analytics-token/), [Upstox usage policy](https://upstox.com/developer/api-documentation/api-usage-policy/), [Kite WebSocket](https://kite.trade/docs/connect/v3/websocket/), [Kite charges](https://support.zerodha.com/category/trading-and-markets/general-kite/kite-api/articles/what-are-the-charges-for-kite-apis), [Kite Rust library](https://github.com/zerodha/kiteconnect-rs)
- **Evidence and statistics:** [survivorship in Indian small caps, 2026 preprint](https://arxiv.org/abs/2603.19380), [52-week high in India, summary](https://factorinvestor.substack.com/p/factor-investor-report-september-027), [George and Hwang 2004](https://www.bauer.uh.edu/tgeorge/papers/gh5-paper.pdf) (search extract)
- **Cup and handle rules:** [AAII 2015](https://www.aaii.com/journal/article/the-cup-with-handle-pattern), [LuxAlgo](https://www.luxalgo.com/library/concept/cup-with-handle-base/)
- **Speed and repeated alerts:** [ripgrep measurements](https://burntsushi.net/ripgrep/), [TradingView on repainting](https://www.tradingview.com/pine-script-docs/concepts/repainting/)

## 10. Next step

Part 8, alerts from intraday and live results. For the daily scanner, step 0a (Warnings tab) is merged.
