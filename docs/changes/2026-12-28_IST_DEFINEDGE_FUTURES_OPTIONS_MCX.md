# Futures, options and MCX with Definedge — 28 December 2026 IST

Step 5 of the [plan for the Symbol Manager](../plans/2026-12-28_IST_DATABASE_SETTINGS_AND_SYMBOL_MANAGER_PLAN.md), on the owner's word "Yes, build them". [#433](https://github.com/dhamnaik-lab/TickAnvil/pull/433). **Merged on 29 December** in [PR #435](https://github.com/dhamnaik-lab/TickAnvil/pull/435), `main @ d927fa13`. GOLDM of MCX was seen live on 29 December; a contract of NFO not yet.

**It needs both parts:** the application rebuilt, and the Definedge plugin 0.4.0, which still has to be built and added.

## What it does

- **The Symbol Manager finds futures and options** of `NFO`, `BFO` and `MCX`, beside shares and indices. `nifty 29dec 25000 ce` finds the option, and `banknifty fut` its three futures. The types Futures, Call options and Put options can be picked.
- **A contract has a name of its own,** as in DhamTaHub-X and AmiBroker: `NIFTY-29DEC2026-FUT`, `NIFTY-29DEC2026-25000-CE`. Its prices are stored under it, in the exchange `NFO`, `BFO` or `MCX`.
- **Trading hours:** `NFO` and `BFO` 09:15 to 15:45, `MCX` 09:00 to 23:55. They can be changed in Database Settings.
- **An expired contract** keeps its prices. "In this database" says on which day it ended.

## How it is safe

- **The plugin finds a contract by its whole name:** underlying, day, strike and side. It gets no code from the app, because an exchange can give the number of an old contract to a new one. So an expired contract is not known any more, and never becomes another one.
- Strikes are exact. A line of the list that is not whole is left out.
- Contracts go into the table `market_symbols`, never into `instruments`. So Bhavcopy, Corporate Actions and the daily scanner do not meet them.

## Tried with the whole real list

The list of 28 December, as DhamTaHub-X had it on this PC. It was only read.

| | Result |
| --- | --- |
| Contracts of `NFO`, `BFO` and `MCX` | 115,917, every one with a name of its own; the longest has 30 of 32 letters |
| Symbols that the plugin gives | 125,150 |
| Giving the list, in an unoptimized build | 7.5 seconds the first time, 5.5 with the kept list. The program then uses 50 MB |
| Keeping it in the app | 1.7 seconds, a file of 33 MB outside the database |
| One search | about 0.2 seconds |

## To know

- **MCX closes at 23:30 in summer and at 23:55 in winter,** and farm goods end earlier. The hours are the later ones all year. They come from brokers' pages and from OpenAlgo. MCX's own page could not be opened.
- **Lot size** is how many times the price one lot is worth: 65 for NIFTY, 100 for `GOLD`, whose lot is 1 kg at a price for 10 g.
- The futures on MCX's own indices are there, such as `MCXBULLDEX`. Currencies and bonds are not.
- Open interest is not stored. Each month is a contract of its own: there is no continuous chart yet.
- After the new plugin was added, **Load again** in the Symbol Manager gets the contracts when today's list was loaded before.
- Searching for a share showed BSE before NSE when BSE has the very symbol as its name too. NSE comes first now.

## Files

| Part | Change |
| --- | --- |
| `crates/eod-plugin-sdk/src/broker.rs` | `BrokerListedV1::app_symbol`, the name of a contract |
| `broker-plugins/definedge` 0.4.0 | `list.rs` reads contracts, `lib.rs` their hours |
| `crates/eod-symbols` | Keeps, searches and adds contracts, and says when one has expired |
| `crates/eod-broker-check`, `crates/eod-broker-kit` | The checking tool knows contracts; a long list is sent without copying it each time |
| `src-tauri-shell/src/database/symbol_manager.rs` | Asks for all kinds |
| `src/features/symbolManager` | Types, names, lots and "Expired on" |

## Checks

| Check | Result |
| --- | --- |
| Contract, broker host, kit, checking tool, symbols, and the Definedge, sample, starter and DhamTaHub-X plugins | PASS |
| `cargo check --tests` of the desktop shell | PASS |
| Whole renderer suite, 5,146 tests, and the type check | PASS |
| `rustfmt --edition 2021 --check` on every changed Rust file | PASS |

## Left

- The tests of the desktop shell, with one new one, run on GitHub after a push.
- **Real prices:** one future of `NFO` beside Definedge's own screen, with price, time and volume, and one of `MCX` in the evening. Each exchange has to be allowed for the account at Definedge.
- Whether MCX sends the volume in lots.
