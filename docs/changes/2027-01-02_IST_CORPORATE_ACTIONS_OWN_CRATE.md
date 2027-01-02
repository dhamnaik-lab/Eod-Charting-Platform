# The Corporate Actions code moves into its own crate — 2 January 2027 IST

Step 5, the last, of the [core without direct links to India code](2027-01-01_IST_CORE_DECOUPLING.md). The owner said "Start now" to "Should I start on the Corporate Actions code while you test?" on 2 January 2027. The plugin crate `crates/eod-plugin-india-ca` has had the pure parts since December 2026. The code that reads the database, downloads and applies is still in the app crate, in `src-tauri-shell/src/database/`: about 43,000 lines of product code and 38,000 lines of tests. It moves in small steps, each on top of the one before, and on top of the [Bhavcopy drafts](2027-01-02_IST_BHAVCOPY_OWN_CRATE.md).

**State: drafts. Not merged, not built for Windows and not seen in the application. The merge waits for the owner's word.**

| | What | Branch |
| --- | --- | --- |
| Step 1 | The core has a crate of its own: schema, settings, locks, price files, journal and plugin host | `claude/ca-1-core-crate` |
| Step 2 | Quotes and the files of the minute prices are in the core crate | `claude/ca-2-core-quotes-and-minutes` |

## Why the core moves first

The Bhavcopy plugin asks the app for prices in a few places, so a small interface was enough. The Corporate Actions code uses the core all over: it reads prices, changes instruments, keeps the ledger of adjustments and refreshes the adjusted files. Its tests open whole databases. A crate cannot depend on the app that contains it, so these parts of the core need a crate that both can use. The [plan of 8 December 2026](../plans/2026-12-08_IST_LEAN_CORE_AND_PLUGIN_SYSTEM_IMPLEMENTATION_PLAN.html) has it too, under the name `crates/eod-core`.

```
app (windows, commands)  ->  plugins  ->  eod-core  ->  eod-feed-kit, eod-plugin-sdk
```

## Step 1: the crate `eod-core`

| In `crates/eod-core/src/` | What it does |
| --- | --- |
| `database/bootstrap.rs` | The tables of a database, and their changes from version to version |
| `database/database_folder.rs` | The folder of a database: its `database.json`, opening it for reading or writing |
| `database/settings.rs`, `storage_mode.rs`, `storage_paths.rs`, `exchanges.rs` | Saved values, where prices are kept, the names of files and exchanges |
| `database/binary_eod.rs`, `eod_binary_state.rs`, `eod_write_journal.rs` | The daily price files: writing, state and the journal |
| `database/database_use/`, `price_store_operation_lock.rs` | Who may read or write the prices at a time |
| `database/database_deletion/` | Deleting a whole database folder, on Windows |
| `plugin_host/` | The register of the plugins and their rules |

- **The app does the same as before.** The files moved as they are. A comparison of all Rust lines, old against new, shows only other paths, other line breaks and the points below.
- The commands of the windows stay in the app, for these files too. So do the list of the known databases and which one is active.
- The core opens a database with the tables of the plugins, but it may not know the plugins. So the app names its plugins once, with `set_built_in_plugins`. If that were ever forgotten, the core would refuse to open a database, and not leave out their tables. In the same case it would refuse to delete a database folder.
- After an interrupted import the Bhavcopy plugin finishes it before the next write. It now gets the interface of the feed kit for its messages, not the whole app.
- **Locks in tests.** The tests of the app keep the locks of the prices in the folder of the test. The app reached that with `cfg(test)`, which does not reach another crate. The core has a feature `testing` for it, and only `[dev-dependencies]` may switch it on. A new test reads all `Cargo.toml` files and fails if a build that ships does.
- Tests that need the plugins or read the source of the app stay with the app, in `price_store_permit_tests.rs`, `india_schema_tests.rs`, `database_deletion_tests.rs` and `plugin_host/india_tests.rs`. One test of the schema is now two: the core alone, and the app with its plugins.
- GitHub now runs the tests of the core crate. On Windows it ran only the tests of the app until now; it runs those of all five crates.
- That showed a fault of the Bhavcopy drafts: one test of captured NSE answers failed on Windows. Git keeps those files as they came, by a rule with their path, and the path in `.gitattributes` was the old one. Only the tests read these files.
- The app has an acceptance build, `wp02-acceptance`, that no check of GitHub compiles. Its way to open a database moved too, so the core has the feature of the same name.

## Step 2: quotes and the files of the minute prices

The price reader of step 3 needs both: a daily chart can read days that were built from minute prices, and a change of a symbol writes quotes anew.

| In `crates/eod-core/src/database/` | What it does |
| --- | --- |
| `quotes.rs`, `quotes/bulk_recovery.rs` | Listing, changing and deleting quotes |
| `intraday_format.rs`, `intraday_store.rs`, `intraday_bar_store.rs` | The files of ticks and minute bars |
| `intraday_time.rs`, `intraday_settings_store.rs` | The trading day of a market, and the stored settings for it |
| `intraday_daily_build.rs` | Days built from minute bars |
| `broker_daily.rs` | Reading the days that a broker gave |
| `records.rs`, `text_values.rs` | Types and checks that the parts share |

- The files moved as they are. Three were split: saving the settings refreshes the minute bars, and storing the days of a broker needs the broker interface, so both stay in the app; and the check of a symbol's name moved from the tick reader to `intraday_store.rs`.
- The test cases that the windows and the Rust code share, `intraday_time_vectors.txt`, moved with `intraday_time.rs`. The window test reads them there.

## What comes next

1. **The rest of the core that Corporate Actions use:** reading prices, changing instruments, the adjusted files and the ledger of adjustments.
2. **The Corporate Actions code itself,** in several steps: names and ISINs, official sources, the actions, history and repair. Only the commands of the windows stay in the app.

## Checks

| Check | Result |
| --- | --- |
| `rustfmt --check` on every changed Rust file | PASS |
| Step 1: the full Rust tests, on Linux | PASS. App 2,112 passed, 41 ignored; core crate 118 and 2 ignored; feed kit 14; Bhavcopy crate 84; Corporate Actions crate 166. Before, the app had 2,228 and 43. 118 tests moved with their code, 2 are new |
| Step 1: every Rust line and the name of every test, old against new | Only the differences named above |
| Step 1: type check for Windows of both builds, and of builds with only one of the two India plugins, tests included | PASS, no new warning |
| Step 1: type check of the acceptance build for Windows, library and tests | PASS. Its program did not compile before this step and does not now: `launch` is private |
| Step 1: the hash of the NSE answer that failed on Windows | The failure comes back with Windows line ends, and goes with the corrected rule |
| Step 1: the parts of a build that ships, from `cargo tree` | The feature `testing` is not in it |
| Step 2: the full Rust tests, on Linux | PASS. App 2,010 passed, 41 ignored; core crate 220 and 2 ignored; feed kit 14; Bhavcopy crate 84; Corporate Actions crate 166. 102 tests moved with their code |
| Step 2: every Rust line and the name of every test, old against new | Only the differences named above |
| Step 2: type check for Windows of both builds, and of builds with only one of the two India plugins, tests included | PASS, no new warning |
| Step 2: the window tests | NOT RUN here, GitHub runs them |
| A Windows build, and the application on copies of the databases | NOT RUN |

## To look at in the application

On copies of a database and of the profile.

- **Step 1:** open the app and a second database; make a new one and delete it again; a daily download with new days, then compare the price files with those of the present app; a price change by hand in the Quote Editor.
- **Step 2:** change, add and delete a quote in the Quote Editor, a minute chart and a daily chart of a symbol with minute prices only; a change in the Intraday settings and back.
