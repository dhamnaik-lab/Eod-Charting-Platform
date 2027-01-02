# The Bhavcopy code moves into its own crate — 2 January 2027 IST

Step 4 of the [core without direct links to India code](2027-01-01_IST_CORE_DECOUPLING.md). The owner said yes to "Should I start moving the Bhavcopy code into its own plugin?" on 2 January 2027. The plugin crate `crates/eod-plugin-india-bhavcopy` has had the pure parts since December 2026. The code that reads the database, downloads and writes prices is still in the app crate, in `src-tauri-shell/src/bhavcopy/` and `nifty_history.rs`. It moves in small steps, each on top of the one before.

**State: drafts. Not merged, not built for Windows and not seen in the application. The merge waits for the owner's word.**

| | What | Branch |
| --- | --- | --- |
| Step 1 | The build without the India plugins has no Bhavcopy code | `claude/bhavcopy-1-plugin-build-only` |

## Step 1: one copy of the code

The app crate has two builds: the one of the owner with the India plugins, and a lean one without them. The lean build still compiled `bhavcopy/`. For that, 14 files held a second copy of what the plugin crate has: types, address templates, parsers, calendar rules, settings and the checks of a holiday file.

- `bhavcopy`, `bhavcopy_recovery` and `nifty_history` are compiled with the feature `plugin-india-bhavcopy` only. The core has not named them since step 2 of the record above, so nothing else had to change.
- The second copies are gone, about 2,460 lines.
- **The app of the owner is the same.** None of the removed lines was ever compiled into it: each stood behind `#[cfg(not(feature = "plugin-india-bhavcopy"))]`.
- One test of the lean build went with them. It said that this build has no Bhavcopy tables and that its stand-in parsers refuse. The tables are still checked, by `p2b_fresh_schema_contains_only_compiled_plugin_tables_and_indexes`, and the stand-ins do not exist any more.
- One window test reads the text of the Rust files. It found the reader of the NSE calendar in the second copy, and now looks in the plugin crate.

## What comes next

What the code still takes from the app, in the order in which it can move:

1. **Calendar, holidays and settings:** SQL on an open connection, and two small downloads. Only the commands of the windows stay in the app.
2. **Downloads:** the HTTP helpers and the stop button of a batch, then the BSE price history and the browser recovery, which need the browser of the app behind an interface.
3. **Prices:** parser, admission, coverage and import. They read and write price files, so the format of a price file needs a home that both the app and a plugin can use. This is the part with a risk for the daily download, and it comes last.

## Checks

| Check | Result |
| --- | --- |
| `rustfmt --check` on every changed Rust file | PASS |
| Step 1, on GitHub: compile of both builds and the full Rust tests (`60ed50fc`) | PASS. 2,304 passed, 43 ignored, the same as on `main` |
| The build without the India plugins had 16 new warnings about code of the core that only a plugin with a daily feed calls | They are off for that build, in `lib.rs`. The build of the owner still reports unused code |
| The window test `BhavcopyOfficialHolidaySync.test.ts`, which failed on GitHub after step 1 | PASS with its new place to look. The full window tests run on GitHub |
| Tests of a build without the India plugins | NOT RUN. GitHub compiles that build but does not run its tests |
| A Windows build, and the application on copies of the databases | NOT RUN |

## To look at in the application

On copies of a database and of the profile.

- **Step 1** changes nothing in the app. One look at the daily download of one date is enough.
