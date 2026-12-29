# Past prices from the broker (backfill) — 29 December 2026 IST

The owner on 28 December: "Still I am not getting historical data, only current data after login", and "Yes, build it" to the [plan](../plans/2026-12-28_IST_BROKER_BACKFILL_PLAN.md). On the local branch `claude/broker-backfill`, which stands on `claude/symbols-while-connected`. **In draft [#434](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/434); all checks of its first push passed on GitHub, also the desktop shell's tests.** The portable build `20261229.003853` has it, made from `733e8589`. The owner uses it with the Definedge plugin 0.5.0 since 29 December.

**Add plugin 0.5.0 before the first Connect in the new build.** With 0.4.0 the new application would load past minutes too, but unrounded, such as 12345.8516 for 12345.85. They would be stored, and correct ones would not replace them later.

## What is different

- **After Connect, at any hour, each live symbol gets the past prices that its broker has:** 1-minute bars and daily bars. They are stored for ever, and joined with the live prices to one chart.
- **A chart of another symbol** of the database gets them too when it is opened while the broker is connected.
- **Only what is missing is asked for.** All symbols get their newest part first, then their days, then what is older. Five minutes after Connect, and after a lost line is back, each is looked at once more, because the minutes around the connection are finished only then.
- **What is there stays.** A bar of the broker fills only a minute without one, and a minute that the live feed saw only a part of: the first one of a symbol after Connect, and the last one of the feed.
- **Daily charts** of symbols without an official daily file show the broker's days, and then those from the minutes. The status bar names them: "Daily bars of Definedge, adjusted". With an official file, nothing changes.
- **After a split** the broker's old days are other ones. The app notices it and loads all of them again.
- **The status** says "Loading past data: 7 of 16 symbols", in the status bar and in Database Settings, and there also what could not be loaded, with the reason. There is no setting.
- A plugin says for each exchange and kind how far back it goes, whether its days are adjusted, whether it still has expired contracts, and what its volume counts. The contract stays version 1. A plugin that offers history and says nothing more is asked for minutes only.

## Files

| Part | Change |
| --- | --- |
| `crates/eod-plugin-sdk/src/broker.rs` | `history` and `historyPauseMs` in `ready` |
| `crates/eod-broker-host` | New `past.rs`: what may be asked for, and what is missing. `feed.rs`: asks the running program for bars. `hours.rs`: hours for the past |
| `crates/eod-symbols/src/links.rs` | `kind_of` |
| `broker-plugins/definedge` 0.5.0 | Daily bars, its limits, past prices rounded to the decimals of the symbol |
| `broker-plugins/sample-broker`, `starter`, `dhamtahub-x` | The two new fields. The last two say nothing about history |
| `src-tauri-shell/src/database`, new | `broker_backfill.rs` (the queue), `broker_backfill_command.rs`, `broker_minutes.rs`, `broker_daily.rs`, `intraday_partial_minutes.rs` |
| The same, changed | `intraday_bar_refresh.rs`, `intraday_daily_build.rs`, `live_tick_join.rs`, `intraday_maintenance.rs`, `data_source.rs`, `eod_data/daily_source.rs` |
| `src/features/dataSource/pastPrices.ts`, new | Asks for the symbols of open charts, and has their charts read again |
| `src`, changed | The status, the name of the daily bars, the notes of the scanner |

**In a database:** the tables `intraday_broker_history` (what was asked for) and `intraday_partial_minutes`, made at the first use, and the folder `intraday/broker_daily`. `eod_data` and `eod_adjusted` are never written. "Delete intraday data" of a symbol removes its part of all three.

## Checks

| Check | Result |
| --- | --- |
| SDK, broker host, symbols, kit, checking tool, and the four plugins | PASS |
| The storage and the queue with a played broker: new and known symbols, partial minutes also after a rebuild from ticks, imported bars, an official file, another broker, a split, refusals, a busy store | PASS, 17 new tests |
| The tests of the intraday store and the live feed that are there already | PASS, but for one, see below |
| `cargo check --tests` of the desktop shell | PASS |
| Whole renderer suite, 5,152 tests, and the type check | PASS |
| `rustfmt --edition 2021 --check` on every changed Rust file | PASS |
| Plugin folder 0.5.0, program SHA-256 `39910C2C…A5DCB4` | Built, not installed |
| Portable build `20261229.003853`, `EOD Chart.exe` SHA-256 `1A6AA3D6…32655C5C` | Built and its file checked, not started. The build before it is kept as `EOD Chart Portable before backfill` |

The tests of the store cannot be compiled with the whole shell on this PC. They were run from the same files in a small program of their own, outside the project. `symbols_and_months_are_found_from_the_folders` fails there: it makes a folder with the name `CON`, which this Windows refuses. Neither that test nor its file was changed.

## Not proven yet

Each of these counts only after it was seen with the owner's account, beside Definedge's own chart: a share of NSE, a share of BSE, an index, a future, an option, a contract of MCX, and daily bars.

- **The volume of MCX, futures and options:** units or lots is not documented. It is stored as it comes. One full minute of the live prices has to be compared with the same minute of the past.
- **Expired contracts** are not asked for.

## First look with the real account, 29 December, 01:23 to 02:05

In build `20261229.003853`, by the owner, and read from the files of the test database.

- **Past prices came** for 17 symbols: shares, indices and six futures of MCX. Minutes from 3 August 2026, 101 trading days, about 36,400 bars for each NSE share and index that was counted. Days from January 2007 for most shares and indices.
- **20 days of minutes of `NSE_INDEX:NIFTY`, 30 November to 28 December, are not rounded.** They look like those of a first Connect with plugin 0.4.0. The largest error is 0.0008. They were left as they are.
- **Days of BSE are not adjusted,** although Definedge's document says that days are: `BSE:TCS` halves on 16 June 2009 and on 31 May 2018, and `NSE:TCS` does not. Only this share of BSE has a history that long in the database.
- **Futures: a contract gets the past of older ones.** Definedge gives days since 2012 for contracts of MCX that end in 2027. The minutes have the same fault. This breaks rule 11 of the plan. Corrected in plugin 0.5.1, see below.
- The owner has seen the live prices of NSE, BSE and MCX.

## No limit of ours, and the label of BSE (plugin 0.5.1)

The owner: "I want complete data history which broker provide after that you set the cap for intraday data?" There were two: 149 days in the Definedge plugin, taken from its document, and 30 days for a plugin that names no limit. Both are gone.

- **The app asks further and further back** until two answers in a row, of 60 days each, have no bar. A pause in the trading of up to that length is not taken for the end. The end is remembered, so the way back is gone once.
- **The Definedge plugin tries every period.** When one is refused, it looks for the earliest start that is answered, once for each run of the program. Days are no longer cut at 20 years either.
- A database of before gets the older part at the next Connect, when there is any.
- **Days are called adjusted for shares of NSE only.** The days of the others are loaded again once, because the label belongs to them.
- Not known until it was tried with the real account: whether Definedge has more than its document says.

| Check | Result |
| --- | --- |
| Definedge plugin, broker host, SDK, checking tool; the store and the queue with 2 new tests | PASS |
| `cargo check --tests` of the desktop shell, `rustfmt --check` | PASS |

## A future has only its own past (plugin 0.5.1)

**What was found.** The stored minutes of Definedge were compared with those that FYERS gave DhamTaHub for the real contracts, only read:

| Definedge calls it | On these days its prices were those of |
| --- | --- |
| `CRUDEOIL-19JAN2027-FUT` | the contracts of August, September, October, November and December, on 13 of 13, 1 of 1, 15 of 15, 78 of 79 and 89 of 91 days |
| `GOLD-05FEB2027-FUT` | those of August and December, on 3 of 3 and 85 of 85 days. **On none of 84 days those of the real February contract** |
| `SILVER-05MAR2027-FUT` | that of December, on 82 of 83 days, and on none of 24 days those of March |
| `GOLDM-05JAN2027-FUT` | those of September and December, on 22 of 23 and 84 of 84 days |

So Definedge keeps one series for the nearest contract, one for the next, and so on. When a contract ends, each series goes on with the one after it.

**What is different.**

- The plugin gives the minutes of a future only from the day after the contract before it ended. That is all that Definedge has of it.
- The list of Definedge does not have contracts that have ended. So the plugin notes from each list which contract follows which. When it does not know the day yet, it takes a later one: up to about ten days less, and no foreign prices.
- Contracts have no daily bars from Definedge any more. Their daily chart is made from their own minutes. From now on they grow with every day.
- Seen for futures of MCX. The same is done for `NFO` and `BFO`. **Options were not compared yet.**
- **What is stored already stays.** The six futures of the test database keep the wrong past, until their intraday data is deleted or a new database is used.

The plugin's 40 tests pass, one of them new for this.

**Built on 29 December from `8590a0f1`, not started yet:** the portable build `20261229.023020` (`EOD Chart.exe` SHA-256 `A9B94923…4EC440`) and plugin 0.5.1 (program SHA-256 `7F02786D…51C0C0`). The build before them is kept as `EOD Chart Portable before no limits`. Add the plugin before the first Connect.

## Good to know

- Partial minutes that were saved before this change have no note. They stay as they are.
- Minutes of Definedge are not adjusted. After a split, a chart in minutes shows the jump.
- The daily scanner and the backtester use the broker's days of a symbol without an official file, and the scanner says so.
- When three symbols in a row get the same refusal, the round ends. The next Connect tries again.
