# Trading hours and one time zone in Database Settings — 28 December 2026 IST

On the owner's word "Yes, build it", after a comparison with other platforms. On the local branch `claude/simpler-live-settings`, which stands on `claude/live-trading-hours` (draft #431). In draft [#432](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/432). **Not in the owner's application yet.**

## What it does

```
 Time zone      [ India (UTC+05:30) v ]  as Definedge
 Save prices    BSE        [09:15] to [16:30]  changed  [ Use 09:15 to 16:00 ]
                NSE        [09:15] to [15:45]
```

- **The hours are typed in Database Settings,** beside each exchange of the live symbols. The broker fills them in. Enter, or leaving the line, keeps a change, and it counts from the next price on, also while the broker is connected. One click brings the hours of the broker back. `9:15`, `09.15` and `0915` are read as well.
- **One time zone.** A database without one gets that of its broker when the broker is chosen or connected. One that was chosen is never changed by itself; a button offers that of the broker.
- **The charts of a database with a broker show this time zone.** The setting "Chart clock" is there only for local databases, which stay as they were.
- The hours are known after the first login or connection with this version, and from then on also while nothing is connected.

## Different from #431

- **The sessions of Intraday Settings no longer decide what is saved.** They are for charts, daily bars and the Backtester. Typing 15:45 there would have moved the usual exit of the Backtester from 15:15 to 15:30, and for one exchange it copied all other settings too.
- **The hours are always on the clock of the broker,** also when the database has another time zone. Otherwise a wrong time zone would leave real prices out. The window says so when the two differ.

## Where it is kept

| What | Where |
| --- | --- |
| Hours that the user typed | In the entry of the data source in the database, `database.dataSource.v1`. They stay with another watchlist or broker, and go when the database is made local |
| Hours and clock of the broker, as last heard | `live.json` of the broker section, beside the number of allowed symbols |
| Time zone | The market time zone that was there already |

No new library, table or plugin version. The Definedge plugin 0.3.0 works as it is.

## What other platforms do

| Platform | Found | Taken over |
| --- | --- | --- |
| [AmiBroker](https://amibroker.com/guide/w_dbsettings.html) | Hours on the clock of the PC and a time shift. They only hide prices | Hours here decide what is saved |
| [Quantower](https://help.quantower.com/quantower/miscellaneous-panels/sessions-manager), [MotiveWave](https://docs.motivewave.com/knowledge-base/general/define-trading-hours) | Hours filled in, exceptions by the user | Yes |
| [OpenAlgo](https://docs.openalgo.in/api-documentation/v1/utilities-api/timings) | A table of exchange, start and end; a change of the user survives updates | Yes |
| [NinjaTrader](https://static.ninjatrader.com/support/helpGuides/nt8/using_the_trading_hours_window.htm) | Templates, holiday lists, a time zone for each template | No: too much. Prices of an earlier day are refused anyway |
| [Sierra Chart](https://www.sierrachart.com/index.php?page=doc/SessionTimes.php), [MultiCharts](https://www.multicharts.com/discussion/viewtopic.php?p=118247) | Separate clocks for hours and charts; users report missing or shifted bars | One time zone |

The help pages of MultiCharts and eSignal could not be opened. For MultiCharts only its forum was read.

## Checks

| Check | Result |
| --- | --- |
| Broker host, checking tool, kit, and the sample, Definedge and DhamTaHub-X plugins | PASS |
| `cargo check --tests` of the desktop shell | PASS |
| Whole renderer suite, 5,144 tests, and the type check | PASS |
| `rustfmt --edition 2021 --check` on every changed Rust file | PASS |
| The new part of the window in a browser, with made-up answers: typing and Enter, a wrong time, back to the hours of the broker, another time zone | PASS |

## Left

- The new tests of `data_source_tests.rs` are compiled here and not run: the tests of the desktop shell are too large for this PC. GitHub runs them after a push.
- A look in the application, after a rebuild by the owner.
