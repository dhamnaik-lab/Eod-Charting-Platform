# Past prices from the broker (backfill) — 29 December 2026 IST

The owner on 28 December: "Still I am not getting historical data, only current data after login", and "Yes, build it" to the [plan](../plans/2026-12-28_IST_BROKER_BACKFILL_PLAN.md). On the local branch `claude/broker-backfill`, which stands on `claude/symbols-while-connected`. **Not pushed.** The portable build `20261229.003853` has it, made from `733e8589` and not started yet. It needs the Definedge plugin 0.5.0, which is built and not installed yet.

**Add plugin 0.5.0 before the first Connect in the new build.** With 0.4.0 the new application would load past minutes too, but unrounded, such as 12345.8516 for 12345.85. They would be stored, and correct ones would not replace them later.

## What is different

- **After Connect, at any hour, each live symbol gets the past prices that its broker has:** 1-minute bars and daily bars. They are stored for ever, and joined with the live prices to one chart.
- **A chart of another symbol** of the database gets them too when it is opened while the broker is connected.
- **Only what is missing is asked for.** All symbols get their newest part first, then their days, then what is older. Five minutes after Connect, and after a lost line is back, each is looked at once more, because the minutes around the connection are finished only then.
- **What is there stays.** A bar of the broker fills only a minute without one, and a minute that the live feed saw only a part of: the first one of a symbol after Connect, and the last one of the feed.
- **Daily charts** of symbols without an official daily file show the broker's days, and then those from the minutes. The status bar names them: "Daily bars of Definedge, adjusted". With an official file, nothing changes.
- **After a split** the broker's old days are other ones. The app notices it and loads all of them again.
- **The status** says "Loading past data: 7 of 16 symbols", in the status bar and in Database Settings, and there also what could not be loaded, with the reason. There is no setting.
- A plugin says for each exchange and kind how far back it goes, whether its days are adjusted, whether it still has expired contracts, and what its volume counts. The contract stays version 1. A plugin that offers history and says nothing more is asked for 30 days of minutes.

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
- The tests of the desktop shell as a whole run on GitHub after a push.

## Good to know

- Partial minutes that were saved before this change have no note. They stay as they are.
- Minutes of Definedge are not adjusted. After a split, a chart in minutes shows the jump.
- The daily scanner and the backtester use the broker's days of a symbol without an official file, and the scanner says so.
- When three symbols in a row get the same refusal, the round ends. The next Connect tries again.
