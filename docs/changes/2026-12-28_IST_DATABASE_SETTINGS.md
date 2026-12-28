# Database Settings: each database has one data source — 28 December 2026 IST

Step 2 of the [plan for Database Settings and the Symbol Manager](../plans/2026-12-28_IST_DATABASE_SETTINGS_AND_SYMBOL_MANAGER_PLAN.md), on the owner's word. **The application is changed, so the owner's rebuild is needed.** It was not tried in the application yet.

## What you see

- **Database > Database Settings** is new, also in the command palette. It has the name of the open database, its **data source** (Local, or an added broker), the watchlist of the **live symbols**, the login, the status, **Connect** and **Disconnect**.
- **Every database begins as Local,** also those of today. A local one gets no live prices.
- **After Database > New Database** the window opens by itself. Closing it leaves the database on Local.
- **The status bar** names the broker, how it stands, and the database that gets the prices: `Definedge: connected > Intraday Database Test`. A click offers Connect or Disconnect, and Database Settings. For a local database without a feed nothing is shown.
- **Settings > Brokers** only adds a plugin, logs in and out, forgets a login and removes. The switches "Brokers", "Enabled" and "Use for live prices", the watchlist and Connect are gone from there.
- **Chart > Live Feed and Replay** has a button "Database Settings" in place of "Broker logins".

**Once after the update:** choose the broker and the watchlist again, in Database Settings. The choice of before belonged to the broker and not to a database, so it is not taken over.

## How it behaves

1. The choice is one entry in the database's own `settings` table (`database.dataSource.v1`). A local database has no such entry.
2. **A copied or moved database asks first.** The folder is kept with the choice. In another folder, Connect is refused until the user confirms the data source.
3. **The name shown is that of the folder.** The name inside a database is the same in a copy.
4. Connect and every change send along which database the user saw. If another one was opened meanwhile, nothing happens and the user is told.
5. While a feed saves into a database, its data source cannot be changed. If the feed belongs to another database, the window names it and offers to disconnect.
6. **Approving a plugin allows it.** A broker that was switched off before can be used when a database chooses it. A plugin whose files have changed since the approval is still refused.
7. Nothing connects by itself, and one feed runs at a time, as before.

## Where it is

| Part | Where |
| --- | --- |
| The choice, and Connect | new `src-tauri-shell/src/database/data_source.rs`; `live_feed_broker.rs` keeps reading the watchlist |
| Brokers without switches | `allow`, `name_of` and `check_offer` in `crates/eod-broker-host/src/desk.rs`; `src-tauri-shell/src/brokers.rs` |
| The window, its state and the status bar | new `src/features/dataSource/` |
| The shorter page | `src/features/brokers/BrokersPage.tsx` |
| Menus | `appMenuModel.ts`, `menuCommandRouter.ts`, `CommandPalette.tsx`, `main.rs` |

The switches and the watchlist of a broker still exist inside `eod-broker-host`, with their tests. The app no longer shows them.

## Checks

| Check | Result |
| --- | --- |
| Renderer: the whole suite | 5,118 passed, 1 skipped |
| Renderer: typecheck | PASS |
| `eod-broker-host` and the sample broker | PASS |
| `cargo check` of the application with all its tests | PASS. One warning, in a file that was not changed |
| Rustfmt of the changed files | PASS |

- **Not run:** the tests of `src-tauri-shell`, among them five new ones for the data source. They are too large for the memory of this PC; GitHub runs them in the draft [PR #427](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/427).
- **Not tested:** the application itself, and a real broker.

## Checks in the application, for the owner

After the rebuild. No broker login is needed for 1 to 5; the sample broker or Definedge for the others.

1. Open `EOD DATABASE`. **Database > Database Settings** says **Local**, and the status bar shows no broker.
2. Open `Intraday Database Test`. Choose the broker as the data source and a watchlist. Close the window and open it again: the choice is still there.
3. Open `EOD DATABASE` again: it is still Local.
4. **Database > New Database**: the window opens by itself. Close it.
5. Close the app, copy a small database folder in the Explorer, and open the copy: it asks "This database was copied or moved", and Connect is off until you answer.
6. **Settings > Brokers** has no switches. **Log in…** works there and in Database Settings.
7. **Connect**: the status bar names `Intraday Database Test`. The data source cannot be changed meanwhile.
8. Open `EOD DATABASE` while connected: the status bar still names `Intraday Database Test`, in yellow. Database Settings says so too.
9. Click the status bar and choose **Disconnect**. It says "not connected" only in the database that has the broker.
10. A replay in **Chart > Live Feed and Replay** still works.

## Risks

- The owner's choice of before is not taken over (see above).
- A renamed folder counts as moved and asks once.
- The app of before ignores the new entry. In it, the choice under Settings > Brokers is in force again.

Backup, in this worktree's `backups`: `pre_opencode_changes_20261228_031236_database_settings`. **Recovery:** revert the commit. The entry in a database can stay; nothing reads it then.
