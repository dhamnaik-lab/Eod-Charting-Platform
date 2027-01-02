# The Bhavcopy code moves into its own crate — 2 January 2027 IST

Step 4 of the [core without direct links to India code](2027-01-01_IST_CORE_DECOUPLING.md). The owner said yes to "Should I start moving the Bhavcopy code into its own plugin?" on 2 January 2027. The plugin crate `crates/eod-plugin-india-bhavcopy` has had the pure parts since December 2026. The code that reads the database, downloads and writes prices was still in the app crate, in `src-tauri-shell/src/bhavcopy/` and `nifty_history.rs`. It moves in small steps, each on top of the one before.

**State: drafts. Not merged, not built for Windows and not seen in the application. The merge waits for the owner's word.**

| | What | Branch |
| --- | --- | --- |
| Step 1 | The build without the India plugins has no Bhavcopy code | `claude/bhavcopy-1-plugin-build-only` |
| Step 2 | Calendar, holidays and settings are in the plugin crate | `claude/bhavcopy-2-calendar-and-holidays` |
| Step 3 | The downloads are in the plugin crate | `claude/bhavcopy-3-downloads` |
| Step 4 | The reader of the daily files and its checks are in the plugin crate | `claude/bhavcopy-4-reader-and-checks` |
| Step 5 | The plan of a batch and the download of a daily file are in the plugin crate | `claude/bhavcopy-5-plan-and-downloads` |
| Step 6 | The import and the run of a batch are in the plugin crate; the app writes the prices behind an interface | `claude/bhavcopy-6-import` |
| Step 7 | The review of the NIFTY history is in the plugin crate | `claude/bhavcopy-7-nifty-history` |

## Step 1: one copy of the code

The app crate has two builds: the one of the owner with the India plugins, and a lean one without them. The lean build still compiled `bhavcopy/`. For that, 14 files held a second copy of what the plugin crate has: types, address templates, parsers, calendar rules, settings and the checks of a holiday file.

- `bhavcopy`, `bhavcopy_recovery` and `nifty_history` are compiled with the feature `plugin-india-bhavcopy` only. The core has not named them since step 2 of the record above, so nothing else had to change.
- The second copies are gone, about 2,460 lines.
- **The app of the owner is the same.** None of the removed lines was ever compiled into it: each stood behind `#[cfg(not(feature = "plugin-india-bhavcopy"))]`.
- One test of the lean build went with them. It said that this build has no Bhavcopy tables and that its stand-in parsers refuse. The tables are still checked, by `p2b_fresh_schema_contains_only_compiled_plugin_tables_and_indexes`, and the stand-ins do not exist any more.
- One window test reads the text of the Rust files. It found the reader of the NSE calendar in the second copy, and now looks in the plugin crate.

## Step 2: calendar, holidays and settings

The plugin crate has three new files, and the app keeps only the commands of the windows. A command opens the database, or says which one is active, and hands it over.

| New in `crates/eod-plugin-india-bhavcopy/src/` | What it does | Came from |
| --- | --- | --- |
| `calendar_store.rs` | Saved holidays, special sessions, and whether a date is a holiday or a skipped weekend | `bhavcopy/calendar.rs` |
| `holiday_store.rs` | The official holiday calendars: the links of their sources, the sync with its preview, and the CSV file | `bhavcopy/holiday_sync.rs` |
| `settings_store.rs` | The saved settings of the Bhavcopy window | `bhavcopy/settings.rs` |

- The SQL, the messages, the limits and the order of the checks are the same. The date window of a batch stays in `bhavcopy/calendar.rs`, because it asks the price store for the newest date.
- A preview of the sync can still be accepted only once, within ten minutes, and only in the database that it was made for. That rule was in a command that no test could call. It has a test now.
- The crate needs three more libraries: `rusqlite`, `reqwest` and `sha2`, in the versions and with the features that the app has. Nothing new is downloaded.
- **GitHub now runs the tests of the two India crates.** Until now it ran only those of the app, so the 177 tests of the two crates ran on no pull request.
- The window test `BhavcopyOfficialHolidaySync.test.ts` now reads the files of the plugin crate.
- This step holds the [correction of the holiday link](2027-01-02_IST_HOLIDAY_SOURCE_LINK.md), which is a pull request of its own.

## Step 3: the downloads

A download needs things that the app has: a browser window, a line in the window of the feed, a folder for its files. So there is a small crate between the two, `crates/eod-feed-kit`. The app and the plugins depend on it, and it depends on neither.

| In `crates/eod-feed-kit/src/` | What it is | Came from |
| --- | --- | --- |
| `host.rs` | What the app does for a feed: show the progress, name the folder for data, get one file through the browser | new; `BrowserRequest` was in `browser_collector.rs` |
| `http.rs` | Reading an answer with a limit | `http_transport.rs` |
| `official_india.rs` | The approved sites of NSE and BSE, and the client for them. Both India plugins use it | `http_transport.rs` |
| `batch.rs` | The stop button of a batch, its workers, and the repeated write when the database is busy | `batch_runtime.rs` |

| New in the plugin crate | What it does |
| --- | --- |
| `transport.rs` | Gets one daily file, with its retries |
| `bse_price_history.rs` | The security-wise history of BSE, for a review. It asks the app for the browser |
| `activity_report.rs` | The report of a batch for the window |
| `batch_types.rs` | What a batch hands from one step to the next |

- The code is moved, not changed. `http_transport` keeps its name in the app and points to the kit, so the code of Corporate Actions did not change. In `browser_collector.rs` only the place of the trait changed.
- The app side of it is `bhavcopy/host.rs`, a short file.
- The BSE history had no test for its run, because it needed a real app. It has one now, with a stand-in for the app: one run at a time, a stop after three refusals, a stop by the user, and a database only when the known codes are wanted.
- The browser recovery of a daily BSE file follows in step 4, with the parser.

## Step 4: the reader of the daily files and its checks

These parts look at prices that are stored already, and they never write one. So the kit got the reading half of a price file, and the app kept the writing half. **A plugin has no function that changes a price file.**

| New in `crates/eod-feed-kit/src/` | What it is | Came from |
| --- | --- | --- |
| `price_file.rs` | The layout of an `.eod` file and every way to read it | `database/binary_eod.rs`, which writes the files and now reads them through the kit |
| `storage_mode.rs` | Whether the prices of a database are in the price files only, or in SQLite too | `database/storage_mode.rs`, which keeps the change of the mode |
| `bars.rs` | The bars that a feed hands over to the writer | `database/bar_batch_ingestion.rs` |
| `PriceStore` in `host.rs` | Two things that only the app knows: how to open a database, and the key of a database file. `database/price_store.rs` answers for the app | new |

| New in the plugin crate | What it does | Came from |
| --- | --- | --- |
| `daily_csv.rs` | Reads the daily files of NSE and BSE into bars | `bhavcopy/parsers/csv.rs` |
| `security_admission.rs` | Holds back a row that is no share, or that could mix two securities | the same name in `bhavcopy/` |
| `index_fallback.rs` | Gets a missing NSE index from the historical page, and never replaces a stored bar | the same name |
| `bse_browser_fallback.rs` | Gets a daily BSE file with the browser when the normal addresses fail | the same name |
| `coverage.rs` | The proof that a date is complete, so that it is not downloaded again | the same name |
| `download_log.rs` | The lines about earlier downloads in the database | `bhavcopy/ingestion.rs` |

- The rules, the SQL, the messages and the order of the checks are the same.
- The accepted names of an NSE index came from the Corporate Actions plugin, through the core. The Bhavcopy crate has the same table of its own, and now uses that one. A test says when the two tables differ. `database/index_aliases.rs` had no other use and is gone.
- The tests that need a real database stay in the app and run the code of the plugin with the price store. The others moved with their code.
- The proof run of the BSE browser recovery needs the real browser, so it stays in the app, in `bhavcopy/browser_proof.rs`. It runs only by hand, on Windows.

## Step 5: the plan of a batch and the download of a daily file

Everything that a batch does before it writes a price, and the report after it.

| New in the plugin crate | What it does | Came from |
| --- | --- | --- |
| `batch_plan.rs` | Which days of each exchange a batch has to download, and in which windows of 90 days | `bhavcopy/mod.rs` and `bhavcopy/calendar.rs` |
| `stored_dates.rs` | Whether the price files hold a bar of a date. The plan asks for it when the calendar calls a day a holiday | `bhavcopy/ingestion.rs` |
| `daily_download.rs` | Gets one daily file from the official addresses, and with the browser when they fail | `bhavcopy/mod.rs` |
| `batch_results.rs` | One final result for each planned file | `bhavcopy/mod.rs` |

- The code is moved, not changed. The search for stored dates opens a price file through the kit, which reads the same bytes.
- Its tests write price files with the writer of the app, so they stay in the app, in `bhavcopy/stored_dates_tests.rs`. The two tests of the windows moved.

## Step 6: the import and the run of a batch

Now the plugin runs the whole download. The app keeps what touches a price file: the locks, the recovery journal, the writer and the checkpoint. Between the two stands `crates/eod-feed-kit/src/price_import.rs`.

| Who | What | Where |
| --- | --- | --- |
| Plugin | The run of a batch, with its windows, workers and stop | `batch_run.rs` |
| Plugin | The download of one date | `single_download.rs` |
| Plugin | Which rows are written, in which order the checks run, and what each result says | `daily_import.rs` |
| Plugin | The rules and the messages while an earlier import is finished | `import_recovery.rs` |
| Plugin | What a run asks the app for: the permit for the prices, the open database, the refresh of the charts | `run_host.rs`, answered by `bhavcopy/host.rs` |
| App | The right to write, and the steps of an import: journal, begin, write, finish, remove | `database/price_store.rs` |
| App | Finishing interrupted imports and waiting checkpoints, for any market | `database/import_recovery.rs`, from `bhavcopy/ingestion.rs` |
| App | The texts about a write for the log | `database/bar_batch_report.rs`, from `bhavcopy/ingestion.rs` |

- **A plugin cannot leave out a step.** The app refuses to write before the journal has begun, to finish an import with a file that was not written, and to remove a journal that is not safe on the disk. A test tries each of them.
- **The rules for the disk did not change:** at most two writers, and only a bar at the end of a file that the journal holds may wait for its sync.
- What is left in `bhavcopy/` is the commands of the windows, `host.rs` and the tests. `ingestion.rs`, `parsers.rs` and the alias `bhavcopy_recovery.rs` are gone. What the tests share is in `test_support.rs`.
- A batch had a second way to import a file, for a kind of file that does not exist. No download could reach it, so it is gone.
- **Two small differences:** after a crash inside a checkpoint the next download goes on from the journal, where it asked for a restart before. And the line that a background checkpoint is complete now comes just before its journal is deleted, not just after.

The old and the new import ran side by side on the same files, in both storage modes: new files, new days, a repair, different prices, unreadable files, an interruption, a shortened and a damaged price file, a file that cannot be written, and one date. Messages, log lines, results, database rows and price files were the same, apart from times and random names.

## Step 7: the review of the NIFTY history

`nifty_history_review.rs` in the plugin crate asks NSE for the official rows, compares them with the chosen file and with the price files, keeps the evidence and writes the approved file. The app keeps the two commands. Its Manual Import writes the approved rows, with the journal and Undo, as before.

Two tests of the chart query use this import. Since step 1 they kept a build with only the Corporate Actions plugin from compiling its tests. They now run only where the Bhavcopy plugin is. Neither GitHub nor the app uses that build.

Now the Bhavcopy code in the app is the commands of the windows, what the app answers to the plugin (`bhavcopy/host.rs`), and the tests that need the database of the app.

## What comes next

The Bhavcopy code is done. Last comes the Corporate Actions code, step 5 of the [record above](2027-01-01_IST_CORE_DECOUPLING.md): about 81,000 lines with its tests, in `src-tauri-shell/src/database/`. It has [a record of its own](2027-01-02_IST_CORPORATE_ACTIONS_OWN_CRATE.md).

## Checks

| Check | Result |
| --- | --- |
| `rustfmt --check` on every changed Rust file | PASS |
| Step 1, on GitHub: compile of both builds and the full Rust tests (`60ed50fc`) | PASS. 2,304 passed, 43 ignored, the same as on `main` |
| The build without the India plugins had 16 new warnings about code of the core that only a plugin with a daily feed calls | They are off for that build, in `lib.rs`. The build of the owner still reports unused code |
| The window test `BhavcopyOfficialHolidaySync.test.ts`, which failed on GitHub after step 1 | PASS with its new place to look. The full window tests run on GitHub |
| Step 2: the full Rust tests of the app and of both India crates, on Linux | PASS. App 2,279 passed, 43 ignored; Bhavcopy crate 39 passed; Corporate Actions crate 166 passed. 26 tests moved from the app to the Bhavcopy crate, 2 are new |
| Step 2: type check for Windows of both builds, tests included | PASS, no new warning |
| Step 3: the full Rust tests, on Linux | PASS. App 2,254 passed, 43 ignored; feed kit 12; Bhavcopy crate 53; Corporate Actions crate 166. 25 tests moved out of the app, and 1 is new |
| Step 3: type check for Windows of both builds, tests included | PASS, no new warning |
| Step 4: the full Rust tests, on Linux | PASS. App 2,233 passed, 43 ignored; feed kit 14; Bhavcopy crate 74; Corporate Actions crate 166. 21 tests moved out of the app, and 2 are new |
| Step 4: type check for Windows of both builds, tests included | PASS, no new warning |
| Step 5: the full Rust tests, on Linux | PASS. App 2,231 passed, 43 ignored; feed kit 14; Bhavcopy crate 76; Corporate Actions crate 166. 2 tests moved out of the app |
| Step 5: type check for Windows of both builds, tests included | PASS, no new warning |
| Step 6: the full Rust tests, on Linux | PASS. App 2,236 passed, 43 ignored; feed kit 14; Bhavcopy crate 76; Corporate Actions crate 166. 5 tests are new |
| Step 6: the import before and after the move, side by side on the same files, in both storage modes | The same messages, log lines, results, database rows and price files |
| Step 6: type check for Windows of both builds, tests included | PASS, no new warning |
| Step 7: the full Rust tests, on Linux | PASS. App 2,228 passed, 43 ignored; feed kit 14; Bhavcopy crate 84; Corporate Actions crate 166. 8 tests moved with their code |
| Step 7: type check for Windows of both builds, and of builds with only one of the two India plugins, tests included | PASS, no new warning |
| Tests of a build without the India plugins | NOT RUN. GitHub compiles that build but does not run its tests |
| A Windows build, and the application on copies of the databases | NOT RUN |

## To look at in the application

On copies of a database and of the profile.

- **Step 1** changes nothing in the app. One look at the daily download of one date is enough.
- **Step 2:** in the Market Holiday tab add a holiday and a special session and delete both again; press Sync Official Holidays for 2026 and accept; read a CSV file of holidays; change a Bhavcopy setting, close the window and open it again. Then the daily download of a date, and of a weekend, which is skipped.
- **Step 3:** the daily download again, with a stop in the middle; the security-wise history of BSE for one code and one month, which opens the browser; the download of Corporate Actions, whose HTTP helpers moved.
- **Step 4:** the daily download of a date that is complete already, which must write nothing; of a date that is missing; and a repair of one date with the switch for it. Then compare the price files with those of the present app, as in the last test.
- **Step 5:** an update of all four exchanges with nothing new; a date range over a weekend and a holiday, which are skipped; and a stop in the middle.
- **Step 6** is the part to test well: a daily update with new days; the same again, which writes nothing; a repair of one date; the app closed in the middle of an import and opened again, then another download; the download of one date; and a range of several months. Then compare the price files with those of the present app.
- **Step 7:** the review of the NIFTY history for one year that the app has already, which must call every row existing and import nothing.
