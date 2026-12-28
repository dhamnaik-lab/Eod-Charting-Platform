# Database Settings and Symbol Manager: test in the application, and five corrections — 28 December 2026 IST

## The test

Portable build `20261228.110330` from `c509ef47`, `EOD Chart.exe` SHA-256 `0C146841DC710048873F885069B3210858E788FC4C2F1DA3A2FE5A5E4CBF6559`, built by the owner. It ran on a copy of `Intraday Database Test` and on new databases, with a profile of its own. The files of the owner's `Intraday Database Test` and broker folder, and those at the top of `EOD DATABASE`, were the same before and after.

| What | Result |
| --- | --- |
| A database begins as Local; its choice and links are there after a restart | PASS |
| A new database opens Database Settings by itself | PASS |
| A copied database asks first, and Connect is off until then | PASS |
| The list of Definedge, 9,233 symbols, without a login | PASS |
| Search, add, remove, Yes, Undo link and Yes again. The 1-minute bars of NSE stay the same | PASS |
| Connect with the sample broker (made-up prices): live prices, a 1-minute chart, 226 of 226 ticks saved | PASS |
| Another database open while connected: yellow, with the right name; Disconnect from the status bar | PASS |
| Replay | PASS |

**Not tested:** a real login and real prices of Definedge, `EOD DATABASE` itself, and its daily scanner.

## The five corrections

| Fault | Now |
| --- | --- |
| An added symbol was missing in the Symbols panel until a search | The panel is read again after adding and removing |
| A new live symbol said "No data" and offered Bhavcopy for up to a minute | The chart says "Waiting for the first live prices of …", and so does the time frame menu |
| From "Add symbol to watchlist", the Symbol Manager offered "The database only" | It offers the watchlist shown in the panel |
| A copied database had its old name in the status bar and the side panels | The name of the folder is shown there, and in Recent Databases and Delete Databases |
| Connect and Disconnect were out of sight while connected; "Undo link" was cut off | The two buttons stay at the bottom, and the text stays on one line |

- A large feed names only its first 20 symbols. For the others, the live watchlist tells whether prices are on the way.
- The rule is in the new `src/features/dataSource/firstPrices.ts`. Only the renderer is changed, no Rust.

## Checks

| Check | Result |
| --- | --- |
| Renderer: the whole suite | 5,133 passed, 1 skipped |
| Renderer: typecheck | PASS |

**Not yet seen in the application.** It needs the owner's next rebuild.

## Noticed, not changed

- "Recent" in the Symbols panel also lists symbols of other databases.
- A removed symbol stays in its watchlist.

Backup, in this worktree's `backups`: `pre_opencode_changes_20261228_120657_symbol_manager_fixes`. The test copy, about 250 MB, is in `tmp/fixtures/symbol-manager-app-test-20261228`. **Recovery:** revert the commit.
