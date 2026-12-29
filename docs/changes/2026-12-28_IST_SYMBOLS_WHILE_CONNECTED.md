# Symbols can be added while a broker is connected — 28 December 2026 IST

Reported by the owner in build with #433: "I am not able to add symbols while broker connected … that is not good behaviour", and corrected on "Yes, fix it". On the local branch `claude/symbols-while-connected`, which stands on `claude/definedge-derivatives` (draft #433). **Not pushed, and not in the owner's application yet.**

## What was wrong

The Symbol Manager refused to load the list of a broker that was connected: "can be loaded after Disconnect". The app allows one program of a broker at a time, and wanted to start a second one for the list. After an update, the list has to be loaded again, so nothing could be searched. Added symbols got prices only after a new Connect.

## What is different

- **The list comes from the program that is connected.** The prices go on meanwhile.
- **The live watchlist is followed.** A symbol that is added to it, or taken out, counts by itself after about 2 seconds, from wherever the watchlist is changed. A changed link in the Symbol Manager counts too.
- For that the app ends the connection and makes it again. **The prices pause for some seconds.** This is recorded as a gap in the live log. What traded in the pause is missing at first, also its volume. The [backfill](2026-12-29_IST_BROKER_BACKFILL.md) of 29 December fills it.
- With more symbols than the broker allows, the prices go on as they were, and the app says why.
- When the new connection fails, it is tried three times. Then the app says so, and the user chooses Connect.
- A broker that is not connected stays so. A replay is not touched.

**The rules are in the app, so they are the same for every broker plugin** that gives a symbol list, and following the watchlist works for all. No plugin has to be built again, and the contract stays version 1.

## Files

| Part | Change |
| --- | --- |
| `crates/eod-broker-host/src/feed.rs`, `desk.rs` | The list from a running program; a feed that goes on for another records the gap |
| `src-tauri-shell/src/database/data_source.rs` | The command `renew_live_symbols` |
| `src/features/dataSource/dataSourceStore.ts`, `src/RootApp.tsx` | Follows the live watchlist |
| `src/features/symbolManager/SymbolManagerDialog.tsx` | Says when prices start |

## Checks

| Check | Result |
| --- | --- |
| Broker host, sample broker (its real program gives the list while its prices go on) and Definedge plugin | PASS |
| `cargo check --tests` of the desktop shell | PASS |
| Whole renderer suite, 5,147 tests, and the type check | PASS |
| `rustfmt --edition 2021 --check` on every changed Rust file | PASS |

## Left

- **The new connection in the application** has no test of its own: ending the feed, saving the last prices and connecting again were only compiled. It has to be seen with a real broker.
- The tests of the desktop shell, with one new one, run on GitHub after a push.
- A pause of a second, without the volume that is lost, would need a live log that can grow. Not planned.
