# Only real market prices are saved — 28 December 2026 IST

Step 1 of the [plan for live prices](../plans/2026-12-28_IST_LIVE_PRICES_HOURS_STORAGE_CHARTS_PLAN.md), on the owner's word "Build step 1".

**Changed later that day, on another branch:** the hours are typed in Database Settings, and the sessions of Intraday Settings no longer decide what is saved. See [the record](2026-12-28_IST_SIMPLER_LIVE_SETTINGS.md).

**It needs both parts to work:** the application rebuilt, and the Definedge plugin 0.3.0. With an older plugin nothing is left out, as before.

## What it does

- **A live price of a broker is saved only** when its own time is of today, from Monday to Friday, and within the trading hours of its exchange. For Definedge these are 09:15 to 15:45 for `NSE`, `NSE_INDEX` and `BSE_INDEX`, and 09:15 to 16:00 for `BSE`. On 28 December a BSE share got its closing price only in the closing session after 15:50.
- **Every other price is left out and counted.** It reaches neither the live log nor a chart. Its volume is not added to the next price.
- **Database Settings shows** the hours while the broker is connected, and how many prices were left out.
- **Change…** opens Intraday Settings. A day or night session that is set there, for the database or for one exchange, comes before the hours of the plugin. It counts from the next price on, also while the broker is connected.
- **Save today's prices anyway** is for a special session. It counts from that moment until midnight, also after Disconnect and Connect, but not after the app was closed.

Before this, every price that had changed was saved at any time of day.

## Not changed

- Imports and replays save everything.
- Prices that are stored already stay.
- The contract for plugins stays version 1. A plugin that names no hours works as before. That is so for the sample broker and the optional DhamTaHub-X plugin.
- No new library, no new table and no new entry in a database.

## Files

| Part | Change |
| --- | --- |
| `crates/eod-plugin-sdk/src/broker.rs` | `tradingHours` in `ready`, checked |
| `crates/eod-broker-host/src/hours.rs` (new), `feed.rs`, `desk.rs` | The rule, the count, the user's hours, and saving all of today |
| `broker-plugins/definedge` 0.3.0 | Its hours |
| `src-tauri-shell/src/database/data_source.rs`, `intraday_settings_command.rs` | Hours from Intraday Settings, and the command `save_all_prices_today` |
| `src/features/dataSource`, `src/features/brokers/brokerTexts.ts`, `src/components/FAQDialog.tsx` | The window, its texts and the help |

One correction on the way: after a lost connection, a gap is now also closed when the first prices that come back are left out. Otherwise the feed would have stood as "Stale" after the market close.

## To know

- **The clock of the PC matters.** "Today" is the date of the PC. With a wrong date, every price is left out, and the count shows it.
- **Hours that the user sets are on the market time zone of the same window.** In the owner's `Intraday Database Test` that zone was `+00:00`, because of `BTCUSD`, until the owner set it to `+05:30` on 28 December at 16:01. Without own hours, the hours of the plugin count, whatever this zone is. Database Settings names the zone of hours that the user has set.

## Checks

| Check | Result |
| --- | --- |
| Contract, broker host, kit, starter, checking tool | PASS |
| Definedge, sample broker and DhamTaHub-X plugins | PASS |
| `cargo check --tests` of the desktop shell | PASS |
| Tests of the desktop shell, with one new one for the user's hours | PASS on GitHub, Windows and Linux, in pull request #431. They are too large for this PC |
| Whole renderer suite, 5,135 tests, and the type check | PASS |
| `rustfmt --edition 2021 --check` on every changed Rust file | PASS |
| The application, build `20261228.161420`, with the owner's own database and profile, at 16:36 | PASS as far as the hour allowed: the plugin was replaced and kept its login, Connect worked, Database Settings showed "BSE_INDEX, NSE_INDEX, NSE: 09:15 to 15:45" and "BSE: 09:15 to 16:00", Change… opened Intraday Settings, Disconnect worked, and no day file changed |

## Left

- Definedge sent no price at that hour. **So the count of prices that were left out, and "Save today's prices anyway", have not been seen in the application.** The closing session of a trading day shows the first.
