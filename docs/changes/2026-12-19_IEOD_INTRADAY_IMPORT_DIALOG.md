# IEOD-01: the intraday CSV import dialog (19 December 2026 IST)

## Status

**Merged: PR #279, `main @ 3e2a41a`.** This record was written while the pull request was open. Phase I6, which followed on the owner's word, has its own [record](2026-12-19_IEOD_I6_INTRADAY_CHARTS.md); since it, charts show imported intraday data. Built on branch `feat/intraday-import-dialog` (cut from `main @ b4a86aa`, which holds phases I1-I5 and CA-01). Owner-approved: asked "Which should I build next, the import dialog or phase I6?", he answered "Import dialog" on 19 December 2026 IST. His word covers the import dialog only. Phase I6 (charts and the time frame menu) and phases I7-I8 are not started and each waits for his word. Decisions D1-D11 of the [design](../plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md) stand as written.

Phase I5 is merged: PR #278, `main @ b4a86aa`, all nine GitHub checks passed. Its [record](2026-12-18_IEOD_I5_BOUNDED_READS.md) was written while its pull request was a draft; this change corrects its status line and the tracking documents.

**Backup:** none. The owner chose a cloud branch and pull request instead of editing on his PC, so `main` stays untouched until he merges.

## What this adds

The tick import of phase I3 and the 1-minute bar import of phase I4 had no command and no screen. This change gives them both, as the design's section 8 describes the dialog:

- **File > Import Intraday CSV** in the native menu, and **Import Intraday Data (CSV)...** in the command palette, open a new window, [ImportIntradayCsvDialog.tsx](../../src/components/ImportIntradayCsvDialog.tsx).
- The dialog reads **tick files** and **1-minute bar files**. It can work the kind out from the header row, or be told.
- **The file's time zone is chosen, never guessed:** UTC, this PC's time, or a typed offset such as `+05:30`. No choice is preselected, and the preview does not run until one is made.
- **The exchange is the name typed in the dialog.** The names the database already holds are offered as suggestions; none is filled in. The dialog names no exchange of its own.
- A **symbol** field, for a file that has no symbol column.
- **Size decimals** (volume decimals for bars) to keep, 0 to 9. For ticks the preview says when the first rows use more decimals than are kept and offers to keep that many.
- For bars: whether **a different bar for a stored minute** replaces the stored bar or is skipped. Nothing is preselected, and bars are not imported until it is chosen.
- **The preview** shows the first 100 rows as they will be stored, before anything is written: line, symbol, the time in the file's zone, the same moment on the chart clock, and the values as exact decimal text. A row the import would reject is shown with its reason. The preview also says which header each field is read from, and whether this import will set the database's market time zone.
- **Progress** while an import runs: rows read and the share of the file, then sorting and checking, then files saved, then the bar build. **Cancel Import** stops it while it reads and checks, and the store is then unchanged; once it saves, it finishes so that every file is whole, and the button says so.
- **The report** for each file: rows read, stored, skipped as duplicates, rejected, out of time order, the first and last time, symbols, 1-minute bars built and **the trades the spike filter left out of bars**; for bars also replaced, skipped, covered by ticks and repeated in the file. Rejected rows are listed with line and reason (the first 200).
- A bar file that **looks like another bar size** is refused with the import's own message and nothing is stored. The dialog then offers **Import as 1-minute data with gaps**, which imports that file with the confirmation the design asks for.
- Several files can be chosen. The first is previewed, and they are imported one after another with the same settings. A file that fails or is cancelled ends the run.

**What does not change.** Charts still cannot show intraday data: that is phase I6, and the dialog says so in its footer. The end-of-day import dialog, the daily store, the daily history and CA-01 are untouched. The stores, file formats and import rules of phases I1-I5 are unchanged: the dialog calls the two imports as they are. No table, settings key or dependency is added.

**The chart clock.** The design's default chart clock (D2) is the PC's local time, and no stored setting changes it yet (the setting comes with the Intraday settings dialog of phase I6). The preview's second time column is therefore this PC's time, read for the moment shown, so a date on the other side of a clock change shows as the PC showed it.

## How it is built

**Rust**

- [intraday_import_api.rs](../../src-tauri-shell/src/database/intraday_import_api.rs): the contract between the dialog and the two imports, version 1, with no Tauri in it. `preview_intraday_csv` reads the first rows through the previews of phases I3 and I4 and returns times as whole UTC microseconds and prices and sizes as exact decimal text. `run_intraday_csv_import` calls `import_tick_csv` or `import_bar_csv` and maps their reports onto one report shape. Inputs refuse an unknown field. A tick import refuses the two bar options, and a bar import refuses to run without the same-minute choice. `IntradayImportSlot` lets one intraday import run at a time and holds its cancel flag. Progress is sent at each new step and at most every 100 ms.
- [intraday_import_command.rs](../../src-tauri-shell/src/database/intraday_import_command.rs): three thin Tauri commands, `preview_intraday_csv`, `import_intraday_csv` and `cancel_intraday_csv_import`. Preview and import open a connection of their own to the active database, so a long import does not hold the connection the charts read with; neither creates a database. Progress goes out as the event `intraday-import:progress`. The import itself takes the price-store operation lock, as it has since phase I3.
- [intraday_bar_import.rs](../../src-tauri-shell/src/database/intraday_bar_import.rs): the "another bar size" refusal is now built in one function and can be recognised by `is_other_bar_size_refusal`. Its text and the import's behaviour are unchanged.
- `database.rs` registers the two modules and re-exports the commands; `main.rs` adds the menu item, its event `menu:importIntradayCsv` and the three commands.

**Renderer**

- Bridge: types and four methods, `previewIntradayCsv`, `importIntradayCsv`, `cancelIntradayCsvImport` and `onIntradayImportProgress`, in `src/types/desktop.ts`, `src/platform/types.ts` and `src/platform/tauriDesktop.ts`. Only the fields of the contract are sent. An intraday import was not treated as a change to end-of-day prices, so it did not drop the daily chart cache. That was wrong once daily bars were built from intraday data, and it was corrected later ([record](2026-12-19_INTRADAY_IMPORT_REFRESH.md)).
- [intradayImport.ts](../../src/features/intraday/intradayImport.ts): the dialog's rules as pure functions: the time zone choice to minutes, the preview and import requests, exact time text for a stored microsecond on any clock, progress text, and the report lines.
- `uiStore.ts` holds whether the dialog is open; `RootApp.tsx` loads it lazily behind the same boundary as the other tools; `menuCommandRouter.ts` and `CommandPalette.tsx` open it.

## For the owner to know

1. **Imported intraday data is on no chart yet.** After an import the report is the proof that the data is stored. The symbols of an intraday-only import are not listed or charted before phase I6.
2. **The first import fixes the database's market time zone** to the file's time zone (phase I3's rule). The preview says so before the import, and the report after it. Choose the file's time zone with care on the first import of a database.
3. **Once the import starts saving, Cancel no longer stops it.** A cancel while reading or checking stores nothing of that file.
4. **Size decimals are fixed per symbol** by the first import of that symbol (phase I3's rule). A later file with another choice is refused with the import's message.
5. **"This PC's time" is offered only when the PC's offset from UTC is a whole number of quarter hours,** which every time zone in use today is.
6. **Closing the window is refused while an import runs.** Use Cancel Import first.

## Tests

**Rust** ([intraday_import_api_tests.rs](../../src-tauri-shell/src/database/intraday_import_api_tests.rs), 18 tests, on the fixtures of phases I3 and I4 and through the real imports): the kind worked out from the header and both refusals; exact decimal text; the tick preview row for row, and shifted by the file's time zone; the bar preview; rejected rows marked with their reason; the 100-row limit; a database with no settings table; an unknown input field refused; the tick import report (85 rows, 5 day files, the market time zone set, one trade left out by the filter) and a second import that stores nothing new; the bar import report; the "another bar size" refusal and the confirmed import after it; option and kind mismatches; a cancelled import that stores nothing; the JSON field names of every type the dialog reads; the progress gate; the one-import-at-a-time slot.

**Renderer**

- [intradayImport.test.ts](../../src/features/intraday/__tests__/intradayImport.test.ts) (41 tests): no time zone choice is an error; UTC, PC time and typed offsets, with the refused forms; size decimals; the preview and import requests field for field; ticks never carry the bar options; bars need the same-minute choice; time text exact to the microsecond in three zones, before 1970, and across a clock change; progress text and when cancel is possible; the report lines for ticks and bars.
- [intradayImportBridge.test.ts](../../src/platform/__tests__/intradayImportBridge.test.ts) (7 tests): the commands called and the exact fields sent; a refusal passed on as it is; cancel; the progress listener and its removal, also when it is removed before it is ready; an intraday import is not in the list of commands that change end-of-day prices.
- [ImportIntradayCsvDialog.test.tsx](../../src/components/__tests__/ImportIntradayCsvDialog.test.tsx) (7 tests): the dialog as first shown: both kinds offered, no time zone and no exchange preselected, no exchange named, Import disabled before a preview, the same-minute question only for bars, the footer's note about charts; the menu, palette and command registrations; no direct Tauri import.
- `lazyToolBoundary.test.tsx`: the new tool is behind the visible boundary (13 boundaries).

The project's tests run without a browser, so the dialog's clicks are not driven by a test: its decisions live in the pure functions above, which are tested, and the on-screen behaviour is the owner's Windows check.

## Checks (agent, cloud copy)

- `rustfmt --edition 2021 --check` on every Rust file of the repository (246 files, as GitHub's gate does): PASS
- The new contract compiled outside the app crate with warnings as errors, together with the real modules of phases I1-I5: PASS (162 tests passed, 0 failed, 5 run on request)
- `cargo clippy --all-targets` on the same build, warnings as errors: PASS
- `npm run typecheck:renderer`: PASS
- `npm test`: PASS (375 files passed, 1 skipped; 2,886 tests passed, 1 skipped)
- `npm run build:renderer`: PASS
- `git diff --check`: PASS
- `cargo check` and `cargo test` inside the app crate: **not run in the cloud copy**, which lacks the system libraries the Tauri shell needs to compile. So `intraday_import_command.rs` and the lines added to `database.rs` and `main.rs` were not compiled here. GitHub's "Rust Compile and Test CI" and "Rust Rustfmt CI" workflows compile and test everything inside the crate, on Linux and on Windows, for this pull request. Do not call them passed until GitHub shows it.
- **Windows portable acceptance: not claimed.** No portable build was made and the dialog was not seen on screen. GitHub's checks are not a Windows on-screen acceptance.

## Owner steps

1. Review the pull request and merge it when GitHub's checks have passed.
2. Pull `main` and rebuild the portable build: this change adds a menu item and a window, so it needs a rebuild to be seen.
3. On Windows: open File > Import Intraday CSV, choose a tick file and a 1-minute bar file in turn, check the preview times against the file, import, and read the report. Import the same file again: every row should be reported as a duplicate.
4. Say what comes next: phase I6 (charts and the time frame menu). It is not started.
