# Delete a symbol from the database by right-click — 29 December 2026 IST

The owner on 29 December: "We need right click option for delete symbol. In sidebar symbols with safely." **Merged on 29 December** in [PR #435](https://github.com/dhamnaik-lab/TickAnvil/pull/435), `main @ d927fa13`. In the owner's build of 29 December from `217f6a25`.

## What is different

- **Right-click a symbol in the side panel, in Symbols or in a watchlist: "Delete from Database..."** "Delete from Watchlist" stays as it was.
- A window shows first what goes: days of ticks, months of 1-minute bars, and the watchlists. **The symbol has to be typed.** Then its prices go (ticks, 1-minute bars, 1-second bars, the days of a broker), and it goes out of every watchlist, out of the Symbols panel and out of the links to the broker's list. It cannot be undone.
- **It is refused:**
  - while a broker is connected to this database or a feed runs. The prices would bring a part of the symbol back.
  - for a symbol with official or imported daily data. Its history and corporate actions stay, and the next update would bring it back.
  - when another database was opened meanwhile, or while another import saves.
- Drawings and alerts of the symbol are not touched.

## Two texts for a broker, corrected at the same time

- **The login window on a new day** said in red "The saved login was not accepted". Now it says, not in red, why a new login is needed, and that a field can stay empty where it says so. A problem after "Log in" is red as before.
- **"No volume: this broker sends none"** was shown when a connection ended before the broker had said anything. Now it is shown only for a connection that was made.

## Files

`src-tauri-shell/src/database/symbol_delete.rs` (the rules) and `symbol_delete_command.rs`, `broker_backfill.rs` (says when nothing is stored any more), `src/features/symbolManager/DeleteSymbolDialog.tsx`, `src/components/Sidebar.tsx`. For the texts: `crates/eod-broker-host/src/desk.rs`, `src/features/brokers/BrokerDialogs.tsx` and `brokerTexts.ts`. `eod_data` and `eod_adjusted` are never written.

When it is interrupted, the prices are gone and the symbol is still there. Deleting it again finishes the work.

## Checks

| Check | Result |
| --- | --- |
| The rules: only this symbol goes, a wrong word, a connected broker, a busy store, a symbol with daily data | PASS, 4 new tests |
| The window: what it says, and when its button works | PASS, 4 new tests |
| The two texts: broker host and the page of the brokers | PASS |
| Whole renderer suite and the type check | PASS, 5,157 tests |
| `cargo check --tests` of the desktop shell, `rustfmt --check` | PASS |

**Looked at in the application** by the owner on 29 December, build `20261229.222128`, with imported symbols.
