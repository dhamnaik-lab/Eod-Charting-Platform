# One Import Screen, Phase N1: Telling a File's Kind (19 December 2026, IST)

**Design:** [One import screen for daily and intraday files](../plans/2026-12-19_IST_ONE_IMPORT_SCREEN_DESIGN.md), sections 3 and 5.
**Baseline:** `main @ b133111` (PR #287, the design).
**Branch:** `feat/import-kind-detection`.
**Status:** merged (PR #288, `main @ ee659b2`); all nine GitHub checks passed, and they compiled and tested the moved daily import code. Not seen on Windows: this phase adds no screen and no menu entry.
**Why:** on 19 December 2026 the owner merged the design and wrote "Time to implement as per docs". This is the first of its four phases. The defaults E1 to E7 are used as the design states them.

## What this phase adds

One read-only command, `inspect_import_files`. Given the paths of picked files, it says for each file whether it holds daily bars, 1-minute bars or ticks, with the reason in a few words, the columns the kind would be read from, and what each of the three readers said about the file. Nothing calls it yet: the screen of phase N2 will.

Nothing else changes for the user. Both import screens, both stores, the file formats and every import rule are as before.

## The rule

The rule is in [import_kind.rs](../../src-tauri-shell/src/database/import_kind.rs). It has no column rules of its own. Each reader sees the file as its import does:

- **The daily reader** is the one the daily import runs, now in [daily_csv_text.rs](../../src-tauri-shell/src/daily_csv_text.rs): it works out the delimiter (comma, tab or semicolon), may read a file with no header row, and reads each row with `parse_row`.
- **The tick and the 1-minute bar readers** are `detect_columns` and `detect_bar_columns`, with the time read by `parse_timestamp_us` and `parse_file_time_us`. They read commas and need a header row, as the two intraday imports do.

A file is read from its start: the header row and at most 64 data rows, and never more than 256 KB. A row that is cut off at that limit is left out.

| What the file shows | Kind | Reason given |
|---|---|---|
| The 1-minute bar columns fit, and every row read has a date and a time of day | 1-minute bars | "a time of day, with open, high, low and close" |
| The tick columns fit, and every row read has a date and a time of day | Ticks | "a time of day, a price and a size" |
| Every row read is a row the daily import reads, the header row (when there is one) names the symbol, date, open, high, low and close columns, and no row has a time of day | Daily bars | "a date with no time of day, with open, high, low and close" |
| The 1-minute bar columns fit, every row read is on 00:00:00 and no symbol has two rows on one date | Not decided | "daily rows with a midnight time" (default E7) |
| The tick and the 1-minute bar columns both fit | Not decided | "the file can be read as 1-minute bars and as ticks" |
| No data row | Not decided | "the file has no data rows" |
| Anything else | Not decided | "no reader can read the file" |
| The file cannot be opened, or its first line is longer than 256 KB | Not decided | "the file cannot be read", with the error |

For a file that is not decided the result still carries the three readers' own sentences, so the screen can show why.

### Three points the design did not spell out

1. **A time of day anywhere in the file keeps it from being daily.** A file with the columns `Ticker,Time,Date,Open,High,Low,Close,Volume` is read by the daily reader alone as a daily file: it takes the date column and would store one row a day out of a file of 1-minute bars. The rule asks the intraday readers first whether the rows carry a time of day, and then the daily reader is not offered. This is a rule of the suggestion only. The daily import itself is unchanged and still reads such a file if it is opened in the old daily screen.
2. **A header row must name the columns of a daily file.** The daily import reads a field it finds no name for from a fixed column: symbol from the first, date from the second, and so on. A file `Date,Open,High,Low,Close,Volume`, with no symbol column, is therefore read with its dates as the symbol. The rule suggests "daily bars" for a file with a header row only when that row names the symbol, date, open, high, low and close columns. Whether a name was found is asked of `build_header_map` itself, so the names it knows are listed in one place only. A file with no header row is read from the fixed columns, as today.
3. **Every row read must fit.** One row among the first 64 that a reader cannot read leaves the file not decided for that reader, with the row named. The imports themselves stay as they are: they count such a row as rejected and go on.

## What moved, and why

The daily import's text rules were private functions inside [imports.rs](../../src-tauri-shell/src/imports.rs), a file of about 3,200 lines that needs the whole desktop shell to compile. They are moved, unchanged, into [daily_csv_text.rs](../../src-tauri-shell/src/daily_csv_text.rs): the delimiter, the header row, the column map, the date formats and `parse_row`. `imports.rs` now imports them. This lets the detection use the daily import's own rules, and lets them be tested without the shell.

The move was checked line by line: the moved text is the old text with `pub(crate)` added, and the rest of `imports.rs` is the old file without those lines. One thing is added there: `first_non_empty_lines` reads the first lines of text that is already open, and `read_first_non_empty_lines` runs on it.

[intraday_tick_csv.rs](../../src-tauri-shell/src/database/intraday_tick_csv.rs) gains two small functions on its own header names, `find_time_columns` and `find_symbol_column`. `detect_columns` and `detect_bar_columns` are not changed.

## Files

| File | Change |
|---|---|
| [src-tauri-shell/src/database/import_kind.rs](../../src-tauri-shell/src/database/import_kind.rs) | New. The rule, `inspect_import_file` and `inspect_import_files` |
| [src-tauri-shell/src/database/import_kind_tests.rs](../../src-tauri-shell/src/database/import_kind_tests.rs) | New. 24 tests |
| [src-tauri-shell/src/database/import_kind_command.rs](../../src-tauri-shell/src/database/import_kind_command.rs) | New. The desktop command, a thin wrapper |
| [src-tauri-shell/src/daily_csv_text.rs](../../src-tauri-shell/src/daily_csv_text.rs) | New file with the text rules moved out of `imports.rs` |
| [src-tauri-shell/src/imports.rs](../../src-tauri-shell/src/imports.rs) | The moved functions are imported; nothing else |
| [src-tauri-shell/src/database/intraday_tick_csv.rs](../../src-tauri-shell/src/database/intraday_tick_csv.rs) | `find_time_columns`, `find_symbol_column` |
| `src-tauri-shell/src/lib.rs`, `database.rs`, `main.rs` | The new modules and the command are declared |
| [src/types/desktop.ts](../../src/types/desktop.ts), [src/platform/types.ts](../../src/platform/types.ts), [src/platform/tauriDesktop.ts](../../src/platform/tauriDesktop.ts) | The types and `inspectImportFiles` on the desktop bridge |
| [src/platform/__tests__/importInspectBridge.test.ts](../../src/platform/__tests__/importInspectBridge.test.ts) | New. 2 tests |

No dependency is added. No market, exchange or trading hours are named.

## The command

`inspect_import_files`, input `{ version: 1, filePaths: [...] }`. Result `{ version: 1, rowLimit: 64, files: [...] }`, one entry per path in the same order:

| Field | Meaning |
|---|---|
| `filePath`, `fileSizeBytes` | The file. The size is null when it could not be opened |
| `kind` | `dailyBars`, `minuteBars`, `ticks`, or null when not decided |
| `reason` | Why, in a few words |
| `columns` | For a decided kind: which header each field is read from |
| `rowsRead` | Data rows read, at most `rowLimit` |
| `readers` | Three entries, daily bars, 1-minute bars, ticks: `fits` and one sentence |
| `error` | Why the file could not be read at all, or null |

A file that cannot be opened is an entry with `error`, not a failure of the call. The command needs no database and takes no lock.

## Checks

Run on 19 December 2026 in the cloud container. The desktop shell cannot be compiled there, so the Rust modules of this phase were compiled and tested in a stand-alone harness that includes them by path; GitHub's checks compile and test the whole crate.

| Command | Result |
|---|---|
| `rustfmt --edition 2021 --check` on all 259 Rust files | PASS |
| Harness `cargo test`: 241 passed, 6 ignored (24 new) | PASS |
| Harness `cargo clippy --all-targets -- -D warnings` | PASS |
| `npm run typecheck:renderer` | PASS |
| `npm test`: 3,169 passed, 1 skipped (2 new) | PASS |
| `npm run build:renderer` | PASS |
| `git diff --check` | PASS |
| Six deliberate mistakes in the rule, one at a time: each made tests fail, and each was removed | PASS |

What the tests state exactly, kind and reason: the cut of the owner's BTCUSD trades (ticks), the cut of his BANKNIFTY file (1-minute bars), a daily file in each of the six date formats the daily import reads, daily files with tabs, semicolons, other column names, an open interest, a byte-order mark and no header row, a column called `timestamp` that holds dates (daily), daily rows stamped with midnight (not decided), 1-minute bars that start at midnight (1-minute bars), a file with no time column, a file that fits ticks and 1-minute bars, rows that cannot be read, empty files, a file that is not text, a missing file, a file of 512 KB told from its start, and a row cut off at the read limit. One test inspects files that are set read-only and compares every byte of the folder before and after.

## Limits and things found

- **Not run here:** the desktop shell's own compile and its tests, `imports.rs` among them. The move was checked by comparing text; GitHub's checks are the proof.
- **Not seen on Windows.** There is nothing to see: no screen calls the command yet.
- **Found in the daily import, not changed:** a file with no header row whose first field is a one-letter symbol the header check knows as a column name (`O`, `H`, `L`, `C` or `V`) has its first row taken as a header row. And, as point 2 above says, a header row that leaves a column out is read from the fixed columns. The detection declines to suggest "daily bars" for the second case; the daily import reads both as before.
- **A tick or bar file with tabs or semicolons** is not decided, because the two intraday imports read commas only.

## Next

Phase N2, the screen File > Import Data, is built on top of this phase ([record](2026-12-19_IMPORT_N2_ONE_SCREEN.md)). It calls this command, shows the kind with "Read as", and runs the two imports that exist.
