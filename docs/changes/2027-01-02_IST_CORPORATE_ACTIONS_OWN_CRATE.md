# The Corporate Actions code moves into its own crate — 2 January 2027 IST

Step 5, the last, of the [core without direct links to India code](2027-01-01_IST_CORE_DECOUPLING.md). The owner said "Start now" to "Should I start on the Corporate Actions code while you test?" on 2 January 2027. The plugin crate `crates/eod-plugin-india-ca` has had the pure parts since December 2026. The code that reads the database, downloads and applies was still in the app crate, in `src-tauri-shell/src/database/`: about 43,000 lines of product code and 38,000 lines of tests. It moves in small steps, each on top of the one before, and on top of the [Bhavcopy drafts](2027-01-02_IST_BHAVCOPY_OWN_CRATE.md).

**State: drafts. Not merged, not built for Windows and not seen in the application. The merge waits for the owner's word.**

| | What | Branch |
| --- | --- | --- |
| Step 1 | The core has a crate of its own: schema, settings, locks, price files, journal and plugin host | `claude/ca-1-core-crate` |
| Step 2 | Quotes and the files of the minute prices are in the core crate | `claude/ca-2-core-quotes-and-minutes` |
| Step 3 | Price reading, instrument changes and adjusted prices are in the core crate | `claude/ca-3-core-prices` |
| Step 4 | Names and ISINs of NSE and BSE, the official sources and the repair of double dates are in the plugin crate | `claude/ca-4-identities-and-sources` |
| Step 5 | The actions themselves are in the plugin crate: fetching, checking, approving, taking back and repairing | `claude/ca-5-actions` |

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

## Step 3: reading prices, changing instruments, adjusted prices

| In `crates/eod-core/src/database/` | What it does |
| --- | --- |
| `eod_data.rs`, `eod_data/` | The daily prices of a chart, a scan, a backtest or a watchlist, over all names that a symbol had |
| `rename_chain.rs`, `instrument_mutations.rs` | The names of a company over time; merging symbols; applying a split, bonus, dividend, rights issue, new name or ISIN |
| `adjusted_eod.rs`, `adjusted_eod/` | The adjusted price files, and when they have to be made anew |
| `adjustment_ledger_host.rs` | How a plugin writes an approved action and takes one back |

- The commands of the windows stay in the app, in files of the same names. They pass the core's functions on, so the rest of the app did not change.
- **The core no longer writes to the table of the Corporate Actions imports.** When the ISIN of a symbol is saved, an import that waited for it goes back to the review. The core did that itself, in a build with the plugin. Now the plugin adds it as a hook, `after_isin_evidence`, and the core runs it at the same place, on the same connection. The strict inserts for the maintenance program moved out of the core too, to `corporate_action_isin_evidence.rs`.
- The rules for the symbols of an exchange come from the plugins, as before. A program that reads prices has to name the plugins first. The app did already; the maintenance program and the acceptance build now do too.
- 17 tests need the symbol rules of India or the tables of its plugins, so they stay with the app. One test of a rights issue now makes its own table of imports and runs without the plugin too.

## Step 4: names, ISINs and official sources

The first part of the Corporate Actions code itself, about 19,000 lines with its tests.

| In `crates/eod-plugin-india-ca/src/database/` | What it does |
| --- | --- |
| `nse_identity_imports.rs`, `nse_identity_imports/` | The names, symbols and ISINs of NSE, today's and the past ones: download, preview, apply and reports |
| `bse_identity_imports.rs`, `bse_identity_imports/` | The same for the codes and names of BSE |
| `official_source_urls.rs`, `official_source_version_history.rs`, `official_source_health.rs`, `official_source_candidate_review.rs`, `official_source_candidate_validation.rs` | The addresses of the official sources: checking them, changing them after a review, and going back |
| `duplicate_date_repair.rs` | Repairing dates that were stored twice |
| `identity_records.rs` | What the windows ask, and what they get |

- The files moved as they are. The commands of the windows stay in the app, in files of the same names, with the same names and answers.
- The plugin has a module `database` with the names of the core's parts, so the moved code reads as before.
- Two downloads of BSE use the browser of the app when the site refuses a plain download. They now ask for it through the interface of the feed kit, as the Bhavcopy plugin does. Their proof runs with the real browser stay with the app.
- **Tests stay off the network.** The code of the plugin does not download in its own tests. The app's tests use the plugin as it ships, so one download that they can reach now refuses in them, with the same message as before.
- The captured file of NSE name changes moved with its test, and its rule in `.gitattributes` too.
- Five window tests read the source of these files by their path and now read both places.

## Step 5: the actions themselves

The last and largest part, about 60,000 lines with its tests.

| In `crates/eod-plugin-india-ca/src/database/` | What it does |
| --- | --- |
| `corporate_action_imports.rs`, `corporate_action_imports/` | Fetching the official notices, matching them with the symbols, checking them against the prices, the approval and its way back, the history of a whole symbol, and the one-time repairs of the maintenance program |
| `corporate_action_history.rs` | The kept reports of the checks |
| `corporate_action_isin_evidence.rs` | What happens to waiting notices when an ISIN is saved |
| `corporate_action_records.rs` | What the windows ask, and what they get: 73 types that were in `database.rs` |

- The files moved as they are. The commands of the windows stay in the app, in files of the same names, with the same names and answers. What approves an action still starts there: the command makes the approval grant, takes the lock of the prices and opens the database, in the same order as before.
- **An interface for the fetches, `ActionHost`.** The fetch shows its progress in the window of the Corporate Actions, and for dated BSE actions it uses a hidden browser window with a profile of its own. That window stays in the app, in `bse_browser.rs`, with the same name, profile folder and limits. The exact address it may open and the check of its answer are in the plugin.
- **The version and the details of the build come from the app.** The kept reports, the report over the whole history and the comparison of splits with prices store them. The app now gives them, because the plugin crate has a version of its own.
- The plugin says itself what the core runs for it, in `database_hooks`. The app no longer names these functions.
- The maintenance program switches on `maintenance-cli` in the plugin crate too. A build that ships has neither.
- 15 tests read the source of the commands and of the code behind them. They now read both places. One window test pins the text of the dividend policy by its hash. That hash is new, because two paths in the policy now start with `crate::`. Nothing else in it changed.
- A new test checks that neither India plugin names the window toolkit or the app.
- `scripts/validate-change.ps1` runs the Corporate Actions tests in the plugin crate too, and checks the format of all crates.

## What is where now

| | Lines of Rust, with tests |
| --- | --- |
| The app, `src-tauri-shell/src` | 146,000 |
| The core, `crates/eod-core` | 37,000 |
| Corporate Actions, `crates/eod-plugin-india-ca` | 96,000 |

The app without its India plugins is a build of its own, as before, and GitHub checks it.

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
| Step 3: the full Rust tests, on Linux | PASS. App 1,926 passed, 39 ignored; core crate 304 and 4 ignored; feed kit 14; Bhavcopy crate 84; Corporate Actions crate 166. 84 tests moved with their code |
| Step 3: every Rust line and the name of every test, old against new | Only the differences named above |
| Step 3: type check for Windows of both builds, of builds with only one of the two India plugins, and of the maintenance program and the acceptance build, tests included | PASS, no new warning |
| Steps 1 to 3: the full Rust tests on a copy with Windows line ends, on Linux | PASS, the same 2,503 tests. It found one more captured NSE answer that the rule in `.gitattributes` has to name; GitHub's Windows check had failed on it |
| Step 3: three window tests read the core's files by their path | FAILED on GitHub with the old paths, corrected |
| Step 4: the full Rust tests, on Linux | PASS. App 1,694 passed, 36 ignored; core crate 304 and 4 ignored; feed kit 14; Bhavcopy crate 84; Corporate Actions crate 398 and 3 ignored. 232 tests moved with their code |
| Step 4: every Rust line and the name of every test, old against new | Only the differences named above |
| Step 4: type check for Windows of both builds, of builds with only one of the two India plugins, and of the maintenance program and the acceptance build, tests included | PASS, no new warning |
| Step 4: the 13 window tests that only read source files | PASS, 85 cases, with a small stand-in for the test program. GitHub runs all window tests |
| Step 5: the full Rust tests, on Linux | PASS. App 1,028 passed, 18 ignored; core crate 304 and 4 ignored; feed kit 14; Bhavcopy crate 84; Corporate Actions crate 1,069 and 21 ignored. 667 tests moved with their code. 4 of them ran on Windows only before, and 1 is new |
| Step 5: the same tests on a copy with Windows line ends, on Linux | PASS, the same numbers |
| Step 5: every Rust line and the name of every test, old against new | Only the differences named above |
| Step 5: type check for Windows of both builds, of builds with only one of the two India plugins, and of the maintenance program and the acceptance build, tests included | PASS, no new warning |
| Step 5: the window tests that only read source files | PASS with a small stand-in for the test program. GitHub runs all window tests |
| A Windows build, and the application on copies of the databases | NOT RUN |

## To look at in the application

On copies of a database and of the profile.

- **Step 1:** open the app and a second database; make a new one and delete it again; a daily download with new days, then compare the price files with those of the present app; a price change by hand in the Quote Editor.
- **Step 2:** change, add and delete a quote in the Quote Editor, a minute chart and a daily chart of a symbol with minute prices only; a change in the Intraday settings and back.
- **Step 3:** daily charts with and without adjustment, of a share, a renamed company, a BSE code and an index; the scanner and a backtest; the watchlist; merging two symbols and applying a split on a copy, then the adjusted prices.
- **Step 4:** Corporate Actions, the tab for names and ISINs: download, preview and apply for NSE and for BSE, and the reports; the former names of BSE companies; Check Source Health; saving an address of a source and putting it back.
- **Step 5:** Corporate Actions on a copy of a database: Fetch Official for NSE and for BSE, also a week that needs the hidden browser; Load & Validate; approving a dividend, a split and a rights issue on the copy, then the adjusted chart; taking one approval back; the report over the whole history and its build details; cancelling a fetch. Then compare the price files with those before: raw `.eod` files must be the same.
