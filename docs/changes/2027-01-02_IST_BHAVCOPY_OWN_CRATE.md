# The Bhavcopy code moves into its own crate — 2 January 2027 IST

Step 4 of the [core without direct links to India code](2027-01-01_IST_CORE_DECOUPLING.md). The owner said yes to "Should I start moving the Bhavcopy code into its own plugin?" on 2 January 2027. The plugin crate `crates/eod-plugin-india-bhavcopy` has had the pure parts since December 2026. The code that reads the database, downloads and writes prices is still in the app crate, in `src-tauri-shell/src/bhavcopy/` and `nifty_history.rs`. It moves in small steps, each on top of the one before.

**State: drafts. Not merged, not built for Windows and not seen in the application. The merge waits for the owner's word.**

| | What | Branch |
| --- | --- | --- |
| Step 1 | The build without the India plugins has no Bhavcopy code | `claude/bhavcopy-1-plugin-build-only` |
| Step 2 | Calendar, holidays and settings are in the plugin crate | `claude/bhavcopy-2-calendar-and-holidays` |
| Step 3 | The downloads are in the plugin crate | `claude/bhavcopy-3-downloads` |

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
- The app side of it is `bhavcopy/host.rs`, 35 lines.
- The BSE history had no test for its run, because it needed a real app. It has one now, with a stand-in for the app: one run at a time, a stop after three refusals, a stop by the user, and a database only when the known codes are wanted.
- The browser recovery of a daily BSE file stays in the app for now, because it uses the parser.

## What comes next

What the code still takes from the app, in the order in which it can move:

3. **Prices:** parser, admission, coverage and import. They read and write price files, so the format of a price file needs a home that both the app and a plugin can use. This is the part with a risk for the daily download, and it comes last.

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
| Tests of a build without the India plugins | NOT RUN. GitHub compiles that build but does not run its tests |
| A Windows build, and the application on copies of the databases | NOT RUN |

## To look at in the application

On copies of a database and of the profile.

- **Step 1** changes nothing in the app. One look at the daily download of one date is enough.
- **Step 2:** in the Market Holiday tab add a holiday and a special session and delete both again; press Sync Official Holidays for 2026 and accept; read a CSV file of holidays; change a Bhavcopy setting, close the window and open it again. Then the daily download of a date, and of a weekend, which is skipped.
- **Step 3:** the daily download again, with a stop in the middle; the security-wise history of BSE for one code and one month, which opens the browser; the download of Corporate Actions, whose HTTP helpers moved.
