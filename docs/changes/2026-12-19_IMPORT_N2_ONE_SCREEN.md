# One Import Screen, Phase N2: File > Import Data (19 December 2026, IST)

**Design:** [One import screen for daily and intraday files](../plans/2026-12-19_IST_ONE_IMPORT_SCREEN_DESIGN.md), sections 2 and 5.
**Built on:** phase N1, [telling a file's kind](2026-12-19_IMPORT_N1_FILE_KIND.md) (merged, PR #288, `main @ ee659b2`).
**Branch:** `feat/import-data-screen`, cut from the branch of phase N1 and brought up to `main @ ee659b2` after the owner merged phase N1.
**Status:** merged (PR #289, `main @ aeb58cf`). **Not seen on Windows:** the screen was built and tested in a cloud container with no desktop shell. The owner's look at it on Windows is the acceptance of this phase.
**Why:** the owner merged the design and wrote "Time to implement as per docs". The defaults E1 to E7 are used as written.

## What the user gets

A new entry, **File > Import Data**, and "Import Data..." in the command palette. The two older entries, "Import CSV / TXT" and "Import Intraday CSV", stay and work as before (default E1).

1. **Choose Files...** One or more CSV, TXT or TSV files.
2. **The list.** Each file is shown with what it looks like (daily bars, 1-minute bars or ticks) and the reason in one sentence. A file whose kind is not decided shows what each of the three readers said about it.
3. **Read as.** A choice beside each file, set to the kind it looks like. A file whose kind is not decided starts as "Leave out", so nothing is imported on a guess (default E3). A file read as another kind than it looks like shows that reader's own sentence under it. A file that cannot be opened can only be left out.
4. **One part of the screen per kind in the pick,** each with the form of the import that exists:
   - **Daily bars:** the form of the daily import, with its exchange, date format, duplicate rule, preview, undo, recovery history and the plugins' review panels.
   - **1-minute bars** and **Ticks:** the form of the intraday import, with its exchange name, symbol, time zone, decimals, the preview of the rows as they will be stored, progress with Cancel, and its report.
   Each part has its own Import button, named for what it imports.
5. **Close.** The screen stays open while an intraday import runs, as the intraday dialog does.

A daily file is never asked for a time zone, and an intraday file is never asked for a date format: a part is shown only for a kind that is in the pick.

## How it is built

The two import dialogs were each one component that was also its own window. Each can now show its form inside another screen:

- [ImportCsvDialog.tsx](../../src/components/ImportCsvDialog.tsx) exports `DailyImportPanel` beside `ImportCsvDialog`. As a part of the screen it takes its files from the screen, shows no file picker and no "Expected Format" box, and has no Cancel button. Everything else is the same code.
- [ImportIntradayCsvDialog.tsx](../../src/components/ImportIntradayCsvDialog.tsx) exports `IntradayImportPanel` beside `ImportIntradayCsvDialog`. As a part of the screen it takes its files and its kind (ticks or 1-minute bars) from the screen, and shows no file picker and no "Data type" choice.

So the screen runs the two imports that exist, with today's commands: `preview_csv` and `import_csv`, `preview_intraday_csv`, `import_intraday_csv` and `cancel_intraday_csv_import`. It adds one call of its own, `inspect_import_files` of phase N1, which reads only.

| File | Change |
|---|---|
| [src/components/ImportDataDialog.tsx](../../src/components/ImportDataDialog.tsx) | New. The screen |
| [src/components/ImportDataFilesTable.tsx](../../src/components/ImportDataFilesTable.tsx) | New. The list of picked files with "Read as" |
| [src/features/importData/importData.ts](../../src/features/importData/importData.ts) | New. What the screen works out from the inspection: the default choice, the groups, the readers' words to show, the counts |
| [src/components/ImportCsvDialog.tsx](../../src/components/ImportCsvDialog.tsx) | `DailyImportPanel`; the dialog itself is unchanged for the user |
| [src/components/ImportIntradayCsvDialog.tsx](../../src/components/ImportIntradayCsvDialog.tsx) | `IntradayImportPanel`; the dialog itself is unchanged for the user |
| [src/store/uiStore.ts](../../src/store/uiStore.ts), [src/RootApp.tsx](../../src/RootApp.tsx) | The screen's open state, and the screen loaded when it is opened |
| [src/features/app/menuCommandRouter.ts](../../src/features/app/menuCommandRouter.ts), [src/components/CommandPalette.tsx](../../src/components/CommandPalette.tsx) | `menu:importData`, and "Import Data..." in the palette |
| `src-tauri-shell/src/main.rs` | The File menu entry "Import Data", first in the menu |
| Tests | [importData.test.ts](../../src/features/importData/__tests__/importData.test.ts) (15), [ImportDataDialog.test.tsx](../../src/components/__tests__/ImportDataDialog.test.tsx) (13), and one line of the lazy tool list test |

No dependency is added. The screen names no market: an exchange is still chosen or typed in each part, as in the two dialogs.

## What this phase does not do (the design's later phases)

- **One exchange field and one report** for the whole pick, and a mixed pick run with one button, group after group, are phase N3. In this phase each part asks its own questions and has its own Import button, and the user presses them one after another.
- **The two older menu entries** go in phase N4, on the owner's word.
- **Other bar sizes, an intraday undo and midnight-stamped daily files** stay as the design's defaults E4, E5 and E7 leave them.

## Checks

Run on 19 December 2026 in the cloud container.

| Command | Result |
|---|---|
| `npm run typecheck:renderer` | PASS |
| `npm test`: 3,197 passed, 1 skipped (28 new) | PASS |
| `npm run build:renderer` | PASS |
| `rustfmt --edition 2021 --check` on all 259 Rust files | PASS |
| `git diff --check` | PASS |
| Four deliberate mistakes in the screen's logic, one at a time: each made tests fail, and each was removed | PASS |

What the tests state: the screen before a file is chosen (no list, no import form, no market named); the list for a file whose kind is told, for daily rows stamped with midnight, for a file read as another kind and for a missing file; every choice locked while an import runs; the intraday form as a part (no file picker, no data type, the bar questions for bars, the button named for the kind) and the daily form as a part (no Browse, the files of the screen); the daily dialog itself as it was; and the menu entry, the palette entry and the screen's wiring.

## Limits

- **Not seen on screen.** The tests render the screen to text; nothing here clicked through it. How the two forms sit one under the other in a real window, and whether the list reads well with long file names, is for the owner's look on Windows.
- **Not compiled here:** the four lines of `main.rs` for the menu entry. GitHub's checks compile them.
- **The daily part shares state with the daily dialog.** A daily import's progress and last result are kept by the app, not by the window, so the daily part shows the result of the last daily import, as the daily dialog does when it is opened again.
- **A running import locks the list.** While any import runs, the files and what they are read as cannot be changed. Two intraday imports cannot run at once; the second is refused in the importer's own words, as today.

## For the owner to try on Windows

1. File > Import Data, choose one daily file and one tick file together: the list names both kinds, and two parts appear.
2. Import the tick part with its exchange name and time zone, then the daily part with its exchange.
3. Choose a 5-minute bar file: it is listed as 1-minute bars by its columns and refused by the bar importer in its own words (default E5).
4. Set a file to "Leave out", and read a file as another kind: the reader's sentence appears under it.
