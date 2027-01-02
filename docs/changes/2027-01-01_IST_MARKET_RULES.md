# The leftover rules of NSE and BSE belong to their plugin — 1 January 2027 IST

The owner chose "The leftover NSE and BSE rules" on 1 January 2027, after the [core without direct links to India code](2027-01-01_IST_CORE_DECOUPLING.md). The core assumed things of every market that are true for India only. The India Corporate Actions plugin, which knows the identity of NSE and BSE, says them now. Each part stands on top of the one before, and the first one on `claude/decouple-3b-core-daily-writer`.

**State: merged on 2 January 2027, on the owner's word "merge the eight drafts in order once checks are green", each pull request after its checks passed. Built for Windows and tested in the application on the same day before the merge, without #505 and #506, see the [test report](../testing/2027-01-02_IST_CORE_DECOUPLING_APP_TEST.md). After the merge the whole was tested too, with #505 and #506: build `20270102.152605` from `main @ 8688dc35`, on copies, nothing found that the merge broke, see the [second test report](../testing/2027-01-02_IST_MERGED_MAIN_APP_TEST.md).**

| | What | Branch | Merged as |
| --- | --- | --- | --- |
| Part 1 | Import, symbol lists and market snapshots ask the plugin of a market | `claude/decouple-4a-market-rules` | [PR #501](https://github.com/dhamnaik-lab/TickAnvil/pull/501), `74428431` |
| Part 2 | So do the scanner's named targets and the rule on short positions of the backtester | `claude/decouple-4b-scan-backtest-rules` | [PR #502](https://github.com/dhamnaik-lab/TickAnvil/pull/502), `aab56f88` |
| Part 3 | A window starts with the user's own market | `claude/decouple-5a-window-first-choices` | [PR #503](https://github.com/dhamnaik-lab/TickAnvil/pull/503), `04c9a028` |
| Part 4 | Money is written in the currency of the market | `claude/decouple-5b-market-money` | [PR #504](https://github.com/dhamnaik-lab/TickAnvil/pull/504), `27380576` |

## How a plugin says it

`MarketRulesV1` of the plugin SDK, one for each exchange, read once when the plugin is registered. An exchange that no plugin knows has no rule, and the core then assumes nothing. A plugin that stops working in a session keeps its rules, so a list does not change then. The India rules stand in `crates/eod-plugin-india-ca/src/market_rules.rs`. The windows have the same in the exchange profiles, `src/plugins/india-ca/exchangeProfiles.ts`.

## Part 1: import, symbol lists, snapshots

| The core assumed | Now |
| --- | --- |
| A share that an import of NSE prices adds has the series EQ | The plugin gives the series. Another exchange gets none, as before |
| The filters `nseEquity`, `nseEq`, `nseEqTradeForTrade` and `nseSme` of a symbol list | The plugin gives the names and their series. A name that no plugin gives is refused with a message |
| A market snapshot of NSE or of all exchanges hides bonds and the like | The plugin names the filter |
| The names of NSE indices, for the Bhavcopy code only | The function stands with the Bhavcopy code |

**A fault that went with it:** the undo of an import removes the empty symbols that the import had added. It looked for the series EQ on every exchange, but only an import of NSE gives one. So the symbols of a BSE import, or of another market, stayed behind without prices. They are removed now. A symbol that got a series, an ISIN or a name from elsewhere stays, as before.

## Part 2: scanner and backtester

| The core assumed | Now |
| --- | --- |
| The scan targets `activeNseEq` and `activeBse` | The plugin gives the names. They are read as a filter on an exchange, which the scanner had already. Saved scans keep their targets |
| A "#" at the end of a BSE symbol means settlement prices | The plugin gives the mark |
| No share of NSE or BSE is sold short in a daily backtest before the user confirms it | The plugin gives the refusal and its text. A market without that rule has none |

## Part 3: the first choices of the windows

| Before | Now |
| --- | --- |
| Import, Backtester and the other windows started with NSE whenever an India plugin was there | They start with the default exchange of Settings. Without one, with the first exchange that a plugin offers and the database has: NSE, then BSE |
| A database without prices offered NSE and BSE by name | The backend tells which exchanges its plugins offer (`offeredExchanges`) |
| The market filter of the Backtester started with NSE_INDEX:NIFTY | It takes the index of the market that is tested, NIFTY for India, until the user types another |
| The decimals of a price stood in the chart engine, for seven exchanges | Each exchange profile has its own |
| The Backtester window knew the rule on short positions | The exchange profile gives it, as the engine's plugin does |

NFO, BFO, CDS and BCD have a profile of their own now. Their charts showed a dollar sign, UTC and millions. They show rupees, Indian time, lakh and crore.

## Part 4: money

| Before | Now |
| --- | --- |
| Every amount of a backtest was in rupees, with Indian grouping, crore and lakh | In the currency of the exchange that is tested. Another market gets its own grouping, with millions and billions |
| A position drawing wrote its amounts in rupees | In the currency of the chart's exchange |

No sign stands where no plugin knows the currency, or where a watchlist has symbols of several. For NSE and BSE everything reads as before. The text of a saved run names its exchange, except for a run over watchlists: there the list takes the currency of the exchange that the window has chosen.

## To know

- A build without the Corporate Actions plugin has none of these rules, so it also gives no series to an NSE import. The app of the owner has the plugin.
- **Seen by a user whose default exchange in Settings is not NSE:** Import and Backtester now start with that exchange.
- With the Corporate Actions plugin switched off in Settings, the windows have no profile for NSE and BSE: prices take their decimals from their size, and money has no sign.

## What is still of one market

On purpose: the texts of `browser_collector.rs` (F-13), the names of the recovery journal on disk (F-14), the rule for a "#" at the end of a BSE symbol in `eod_data.rs`, and the contract names `nseEquity`, `activeNseEq` and `activeBse` in `desktop.ts` and `nativeScanContract.ts`, because saved scans hold them.

Not done:

- **Tables and SQL:** the column `instruments.bse_security_code` and its copy into the external ids, `download_log`, and the ISIN rules. This needs a migration of every database.
- **Windows, small:** the grouping of digits is Indian on every price scale and for counts of symbols, the two ready-made cost models of the Backtester are those of NSE, the examples in some empty fields and in the preview of a quote export name NSE, and the DNN forecast is trained for NSE and BSE.
- **Holidays:** `marketHolidaysService.ts` names the exchanges that share the days of NSE and BSE. It reads the calendar of the Bhavcopy plugin, so it goes with that code.
- **The plugin code itself:** the Bhavcopy code (about 16,000 lines) and the Corporate Actions and identity code (about 68,000 lines) still compile inside the app crate.

## Checks

| Check | Result |
| --- | --- |
| `rustfmt --check` on every changed Rust file | PASS |
| Part 1: the full Rust tests on GitHub at `dd883815` (2,302 passed, 43 ignored as before), and the compile of the build without the India plugins | PASS |
| Part 2: the full Rust tests on GitHub at `fe7a4b10` (2,303 passed, 43 ignored as before), and the compile of the build without the India plugins | PASS |
| Part 3, at `54fcfb4d`: the full Rust tests on GitHub (2,303 passed, 43 ignored as before), the compile of the build without the India plugins, all renderer tests (8,288 passed, 1 skipped as before), the type check and the renderer build. One line of the Backtester window was changed after that | PASS |
| Part 4, at `813145d7`: the full Rust tests on GitHub (2,303 passed, 43 ignored as before), the compile of the build without the India plugins, all renderer tests (8,290 passed, 1 skipped as before), the type check and the renderer build. The line of part 3 came in after that | PASS |
| First check of the pull request of part 4: one Renko test, which this work does not touch, needed 5.2 seconds on a slow machine of GitHub and has 5. It needs 2 to 3.5 elsewhere. It now compares its half a million bricks in a cheaper way, as strictly as before | CORRECTED |
| First check of the pull request of part 2: one test of the broker host, which this work does not touch, failed on the Intel Mac of GitHub. The host counts the prices that it leaves out just before it hands on the trades, and the test waited for the count only. It now waits for both. The host itself is unchanged | CORRECTED |
| The named Rust tests on Windows, default build, at `d5a5081e` | PASS (1,526 passed, 34 ignored) |
| Tests of a build without the India plugins, on Windows, 2 January 2027: `normalized_feed_writer`, `data_feed_host`, `bootstrap`, `database_hooks` | PASS (24 passed, 1 ignored) |
| Windows build `20270102.123453` from `d5a5081e`, and the application on copies of the databases | PASS, apart from the undo of an import in points 1 and 2 of the list below. See the [test report](../testing/2027-01-02_IST_CORE_DECOUPLING_APP_TEST.md) |
| The undo of an import | PARTLY. In a new database it removes the empty symbol, for NSE, BSE and NASDAQ. In a database with adjusted price files it keeps the symbol, as the app of before does: the row in `adjusted_eod_sync_state` counts as a use of the symbol |

## To look at in the application

On copies of both databases and of the profile.

1. Import a small CSV of NSE prices with a new symbol: the symbol has the series EQ. Undo it: the symbol is gone.
2. The same for BSE: no series, and the undo removes the symbol too.
3. Market snapshot and the symbol list of NSE show as many symbols as the app of before, without bonds.
4. A saved scan, and a scan of the whole of NSE and of BSE: the same number of symbols and the same results as the app of before.
5. A daily backtest with a short side on an NSE share is refused with the same text until the box is ticked.
6. Import, Backtester and Scanner start with the default exchange of Settings. Set it to BSE, then to none, and look again.
7. Backtester, market filter: NSE_INDEX and NIFTY are filled in, and a typed benchmark stays.
8. Price labels of an NSE share and an index have two decimals. A chart of an NFO future, if there is one, shows rupees and IST.
9. A backtest of an NSE share, a saved run and a comparison of two runs: the amounts are the ones of before, with ₹, lakh and crore.
10. A Long Position drawing with an account and a risk: its label and its settings show ₹.
11. A new empty database with an exchange such as NASDAQ: no ₹ in the Backtester, no benchmark, and no NSE as the first choice.
