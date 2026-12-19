# One Import Screen, Phases N3 and N4: One Exchange Field, One Import Button, One Report, and the Old Entries Removed (19 December 2026, IST)

**Design:** [One import screen for daily and intraday files](../plans/2026-12-19_IST_ONE_IMPORT_SCREEN_DESIGN.md), section 5, phases N3 and N4.
**Built on:** phase N2, [File > Import Data](2026-12-19_IMPORT_N2_ONE_SCREEN.md) (merged, PR #289), and `main @ d54b765`.
**Branch:** `feat/import-data-n3-n4`.
**Status:** merged (PR #291, `main @ 02e5aae`), one pull request for both phases, as the owner asked. On 19 December he merged PR #291, rebuilt, and tried the screen on Windows with a 1-minute file: his screenshots show Import Data as the only import entry of the File menu, the one exchange field and the one Import button, which is live once the part's questions are answered. Later that day he pressed Import on a 1-minute file of BAJAJ-AUTO: 92,949 of 92,949 rows stored, none rejected. A mixed pick is not reported. A minimize and restore lost the part's choices; that is fixed for every window in [a change of its own](2026-12-19_MINIMIZED_WINDOW_KEEPS_CONTENT.md). **Not seen on Windows, and the run of the parts was not exercised in a live window:** the repo's tests have no browser, so the rules of the run are tested as functions and the screen's parts as rendered markup. The owner's try of a mixed pick on Windows is the acceptance of phase N3.
**Why:** on 19 December the owner wrote "Can you complete Phase N3 and N4 in one bound?" after he rebuilt from `main @ d54b765`.

## What the user gets

### Phase N3

1. **One exchange field.** File > Import Data asks once, above the parts, for the exchange name the symbols are stored under. It applies to every file of the pick. The daily part and the intraday parts no longer ask for it. The field starts empty unless the app's settings or a plugin supply a name (default E6), and it offers the names the app knows as suggestions; any name can be typed. It is stored as both imports store it: upper case, with "-" written as "_".
2. **One Import button.** It starts the parts one after the other, daily bars first, then 1-minute bars, then ticks (default E2). A part's own Import button is gone. Beside the button the screen says in one sentence why it cannot be pressed: no file to import, no exchange name, or the first thing a part still needs, such as the time zone.
3. **A part that does not import every file ends the run.** The parts after it are not started. After the cause is put right, the button reads "Import the Rest" and starts only what is not imported yet; a file that was imported is not imported again.
4. **One report.** Under the button, every picked file is listed with what it was read as, its result (Imported, Not imported, Cancelled, Waits for your answer, Not started, Left out) and one sentence on what happened, with a count such as "2 of 3 files imported." Each part keeps its own full report with the rejected rows and their reasons.
5. **The question about gaps stays in its part.** A 1-minute file that looks like another bar size is not stored; the report says it waits for an answer, the answer is given in the 1-minute bars part as before, and the report is updated.
6. The screen cannot be closed while a run of the parts is on, because the next part starts when the one before it has answered. In phase N2 a daily import could be left running behind a closed screen.

### Phase N4

1. **File > Import Data is the only import entry.** "Import CSV / TXT" and "Import Intraday CSV" are gone from the File menu, and "Import Data (CSV)..." and "Import Intraday Data (CSV)..." from the command palette.
2. **The daily import's history stays reachable.** The recovery history with its undo and the plugins' review panels were reached through the daily import's window. With a daily file in the pick they are in the daily bars part, as in phase N2. With none, Import Data shows a closed section "Daily import history, undo and reviews" that holds them.
3. Texts that named the old entries name File > Import Data: the chart's notice for a symbol with no intraday data, and the history review's line on undo.

## How it is built

- [importData.ts](../../src/features/importData/importData.ts) holds the rules as functions with no screen in them: the exchange name (`importExchangeName`), the parts a press starts (`importPartsToRun`), what follows a finished part (`nextImportPart`, `importOutcomeComplete`), the one sentence beside the button (`importRunBlocker`), the button's words (`importRunButtonLabel`), the report (`importReportRows`, `importReportSummary`, `importStatusLabel`) and what a part tells the report (`intradayFileOutcome`, `dailyImportOutcome`, `notStartedOutcome`). An outcome belongs to the files it was made for; a part whose files change has no outcome.
- [ImportDataDialog.tsx](../../src/components/ImportDataDialog.tsx) holds the exchange field, the queue of the run, what each part last said about being ready, and each part's outcome. It gives every part a `shared` value: the exchange name, a counter that goes up when the part is to start, and two functions the part calls (`onReadyChange`, `onOutcome`).
- [ImportCsvDialog.tsx](../../src/components/ImportCsvDialog.tsx): the daily import's start moved unchanged from the button's click into `runImport`, which also returns the outcome. With `shared`, `DailyImportPanel` takes the exchange from the screen and shows neither its Exchange choice nor its Import button. With `historyOnly` it shows the recovery history and the review panels alone.
- [ImportIntradayCsvDialog.tsx](../../src/components/ImportIntradayCsvDialog.tsx): with `shared`, `IntradayImportPanel` takes the exchange from the screen, shows neither its Exchange field nor its Import button, starts on the screen's counter, imports only files not yet imported, and reports every file's outcome.
- [main.rs](../../src-tauri-shell/src/main.rs): the two `.text(...)` lines of the File menu are removed. Nothing else in Rust changes: the two menu ids stay reserved and routed, so no id a plugin could not use before becomes free.
- [CommandPalette.tsx](../../src/components/CommandPalette.tsx): the two entries are removed.

**Left in place on purpose:** the two old windows (`ImportCsvDialog`, `ImportIntradayCsvDialog`), their store actions and their `menu:` routes are still in the code, and nothing in the app opens them. Their forms are the parts of the one screen, so only the window shells are unused. Removing the shells is a separate cleanup.

## Rules that did not change

Every rule of the two imports is the code that was there: detection, previews, the daily duplicate rule and undo, the exchange mismatch warning of the daily import, the intraday time zone and decimals, duplicates, the sparse-minutes question, Cancel, and that an intraday import has no undo (E4). Other bar sizes are still refused (E5), and midnight-stamped daily files are still not decided (E7). No market is built in: the exchange field names none.

## Checks

| Command | Result |
| --- | --- |
| `npx tsc -p tsconfig.json --noEmit` | PASS |
| `npm test` | PASS: 3,229 passed, 1 skipped |
| `npm run build:renderer` | PASS |
| `rustfmt --edition 2021 --check` on every Rust file | PASS |
| `git diff --check` | PASS |
| Rust compile of the desktop shell | Not run here: the Tauri crate cannot be compiled in the cloud container. GitHub's checks compile it. |

New and changed tests: [importData.test.ts](../../src/features/importData/__tests__/importData.test.ts) (12 new: the order of the run, stopping at a part that did not finish, "Import the Rest", the blocker sentence, the report, the outcomes), [ImportDataDialog.test.tsx](../../src/components/__tests__/ImportDataDialog.test.tsx) (the parts without their exchange and Import button, the history section, the one entry in the menu and the palette), [ImportIntradayCsvDialog.test.tsx](../../src/components/__tests__/ImportIntradayCsvDialog.test.tsx) and [chartIntradayBarsIEOD01I6.test.ts](../../src/features/charts/__tests__/chartIntradayBarsIEOD01I6.test.ts) (the new texts).

## For the owner on Windows

1. File menu: only "Import Data" is left of the three import entries.
2. Pick one daily file and one intraday file together, type an exchange name, answer each part's questions and press Import once. Daily bars run first; the report lists both files.
3. Leave the time zone of an intraday part unset: the sentence beside Import says so and the button cannot be pressed.
4. With no daily file picked, open "Daily import history, undo and reviews" and see the history of earlier daily imports.

## Limits

- Not seen in a real window. The order of events between the screen and its parts is tested as rules and read from the source, not run with a browser.
- One exchange name for the whole pick. Files for two exchanges are two picks.
- The daily import reads its files in one run and counts them together, so the report shows the same counts for every daily file of a pick.
