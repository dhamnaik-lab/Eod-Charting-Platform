# Symbol Manager for shares and indices — 28 December 2026 IST

Step 4 of the [plan for Database Settings and the Symbol Manager](../plans/2026-12-28_IST_DATABASE_SETTINGS_AND_SYMBOL_MANAGER_PLAN.md), on the owner's word. **The application is changed, so the owner's rebuild is needed.** It was not tried in the application yet.

**It needs version 0.2.0 of the Definedge plugin.** That is built, on the owner's word, in `release/broker-plugins/definedge` of the worktree `first-direct-broker-f7d539`, 1.9 MB. SHA-256 of `eod-broker-definedge.exe`: `306CC53DEEDC384EE344CEB9A4E17DA68F9A4F9F2413338EA876FFBBC71F90E8`. With 0.1.0, the Symbol Manager says that this version gives no list.

## What you see

- **Database > Symbol Manager** is new. It also opens from Database Settings, from the command palette, and from "Add symbol" of the Watchlist panel when the database does not have what you typed.
- **Add symbols:** search by symbol or company in the broker's list, mark lines, and add them to the database and to a watchlist. The watchlist of the live symbols is offered first. This works in an empty database too.
- **In this database:** the live symbols, those added here, and those with only intraday prices. Each line says how the broker knows it, and has its last live price while a feed runs.
- **A question** for each symbol that has another name at the broker: "Is NSE:BANKNIFTY the index Nifty Bank of Definedge?" After **Yes** it gets live prices from the next Connect on. **The name and the stored prices stay as they are.** Every answer can be taken back.
- For a local database the window says that a broker is needed.

## How it behaves

1. **Only the very same name fits by itself.** A question comes in three cases: the ISIN is the same (a renamed share), the exchange has an index of that name and no share, or only the signs differ (`M-M` for `M&M`).
2. A share with the same name and another ISIN is known, and the line says that the ISINs differ.
3. **The list is loaded once a day,** when the window is opened, and kept outside every database. Loading starts the plugin without a login. While the broker is connected it cannot be loaded; the last list is used.
4. **Added symbols are apart from the daily ones,** in a table of their own. Bhavcopy, Corporate Actions and the daily scanner do not see them. The symbol search and the watchlists do.
5. A linked symbol follows the broker's list: when its code changes there, the new one is used. When it is gone, it gets no prices, and never those of another one that has the old code now.
6. **Remove** takes out only what was added here, and no price.
7. A database that never uses this gets no new table.

## Different from the plan

- **A link is kept only for a symbol with another name,** not for each. The very same name needs none.
- A copy of the live prices is shown in the list of the database, and not in a view of its own.
- Links are not moved when symbols are merged. The target of a merge has its own name, which is asked for again if needed.

## Tried with real data

Definedge's list of 27 December and the owner's two databases, all only read, with a small trial program:

| What | Result |
| --- | --- |
| `Intraday Database Test`, 6 symbols | `NSE:BAJAJ-AUTO` is known. `NSE:NIFTY` and `NSE:BANKNIFTY` are asked about, with the right index. `BTCUSD` (3 times) is not at Definedge |
| `EOD DATABASE`, 14,984 shares and indices | 8,373 known, one of them with another ISIN (`MITTAL`). 416 renamed shares would be asked about, such as `TAJGVK` for `KRISHNAGVK`. The window looks only at the live ones of them |
| Speed | The list of 9,233 is kept in 0.1 seconds and searched in 0.01. 2,000 symbols are compared in under a second |

## Checks

| Check | Result |
| --- | --- |
| Renderer: the whole suite, and typecheck | 5,126 passed, 1 skipped |
| `eod-symbols` (new), `eod-broker-host`, the sample broker | PASS |
| `cargo check` of the application with all its tests | PASS |
| Clippy of `eod-symbols`, and Rustfmt of the changed files | PASS |

- **Not run:** the tests of `src-tauri-shell`, among them two new ones. GitHub runs them in the draft [PR #429](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/429).
- **Not tested:** the application, and the real Definedge.

## Checks in the application, for the owner

After the rebuild, and with the Definedge plugin 0.2.0 added. **No login is needed for 1 to 6.**

1. Open `Intraday Database Test` with Definedge as its data source. **Database > Symbol Manager** loads the list by itself: about 9,000 symbols.
2. Search `nifty bank`, and then `reliance`.
3. Add `RELIANCE` of NSE to your watchlist. It is in the Watchlist panel, and its chart opens without prices.
4. Choose **Show**: `NIFTY` and `BANKNIFTY` are asked about. Say **Yes** to both. Their charts and names are as before.
5. Say **Undo link** for one, and **Yes** again.
6. Type a share that is not in the database into "Add symbol to watchlist". The line below opens the Symbol Manager with it.
7. Create a new database, choose Definedge, and add symbols to it.
8. On a trading day: Connect, with `NIFTY`, `BANKNIFTY` and `BAJAJ-AUTO` in the live watchlist. All three get prices, and "In this database" shows them.
9. `EOD DATABASE` stays Local. Its symbol search and scanner are as before.

## Risks

- A symbol without prices opens an empty chart until the first price comes. History from the broker is a later step.
- New live bars of `NIFTY` and `BANKNIFTY` have no volume, while the imported ones have.

Backup, in this worktree's `backups`: `pre_opencode_changes_20261228_103242_symbol_manager`. **Recovery:** revert the commit. The two new tables in a database can stay; nothing reads them then.
