# One Import Screen for Daily and Intraday Files: Design (19 December 2026, IST)

**Baseline:** `main @ 9a81f1a` (PR #286 merged).
**Status:** **Design merged (PR #287, `main @ b133111`). Phase N1, the detection of a file's kind, is merged ([record](../changes/2026-12-19_IMPORT_N1_FILE_KIND.md), PR #288, `main @ ee659b2`). Phase N2, the screen File > Import Data, is merged ([record](../changes/2026-12-19_IMPORT_N2_ONE_SCREEN.md), PR #289, `main @ aeb58cf`); it is not yet seen on Windows. Phases N3 and N4 are built together and merged ([record](../changes/2026-12-19_IMPORT_N3_N4_ONE_RUN.md), PR #291, `main @ 02e5aae`); the owner saw the screen on Windows with a 1-minute file on 19 December.** On 19 December 2026 the owner merged the design and wrote "Time to implement as per docs", so the defaults E1 to E7 in section 6 are used as written.
**Why:** on 19 December 2026 the owner asked "why do we need two separate importer? For daily and Intraday?" and, told that one screen could send each file to the right store, said yes to a short design.

## 1. What exists today

Two import screens, built at different times, each with its own commands:

| | Daily: "Import CSV / TXT Data" | Intraday: "Import Intraday CSV" |
|---|---|---|
| Opened from | File menu (`menu:importCsv`), command palette "Import Data (CSV)..." | File menu (`menu:importIntradayCsv`), command palette "Import Intraday Data (CSV)..." |
| Screen | [ImportCsvDialog.tsx](../../src/components/ImportCsvDialog.tsx) | [ImportIntradayCsvDialog.tsx](../../src/components/ImportIntradayCsvDialog.tsx) |
| Commands | `preview_csv`, `import_csv` ([imports.rs](../../src-tauri-shell/src/imports.rs)) | `preview_intraday_csv`, `import_intraday_csv`, `cancel_intraday_csv_import` ([intraday_import_api.rs](../../src-tauri-shell/src/database/intraday_import_api.rs)) |
| Writes to | The daily store: one file per symbol, one row a day | The tick store (a file per UTC day) or the 1-minute bar store (a file per month), then builds bars |
| Files in one run | Several | Several, all read as the same kind |
| It asks | Exchange, date format, what to do with a duplicate, header row, trim | Data type (ticks, 1-minute bars or "work it out"), exchange name, symbol when the file has none, the file's time zone, size decimals, what to do with a different bar for a stored minute |
| Preview | The first rows as text | The first 100 rows as they will be stored, with the rows that would be rejected |
| While it runs | Progress | Progress in phases, and Cancel until the save begins |
| Afterwards | Undo and a recovery history | A report. No undo; one symbol's intraday data can be deleted in File > Intraday Settings |
| Plugin hooks | Pre-import guards from plugins; the exchange offered first comes from a plugin when one is built in | None |

Both use the same file picker (`pickCsvFiles`). Nothing else is shared.

**What is really different** is where the data goes and the questions each kind needs: a daily row has a date and no clock, so it needs no time zone; a tick has no open, high, low or close. **What need not be different** is the place the user starts from. Today the user must know the kind of a file before choosing a menu entry. A file opened in the wrong screen is refused only after it is picked, in that importer's words: by the code, the daily importer answers a date that carries a time of day with "Unsupported date format".

AmiBroker, which the owner named as a model, has one ASCII importer for every interval: a format definition names the columns, with a `TIME` field and a tick mode for intraday files (its guide, "Import from ASCII file"; read for this design on 19 December 2026).

## 2. What is proposed

**One screen, File > Import Data.** The user picks files. The app says what each file looks like, shows only the questions that kind needs, and runs the importer that exists for it. The two stores, their file formats and every import rule stay exactly as they are.

1. **Pick.** One or more CSV, TXT or TSV files.
2. **Detect.** For each file the app reads the header row and the first rows, and says "Daily bars", "1-minute bars" or "Ticks", with the reason in a few words ("a date with no time of day", "a time of day and open, high, low, close", "a time of day, a price and a size").
3. **Confirm the kind.** A "Read as" choice sits beside each file, set to what was detected. Detection is a suggestion: nothing is read into a store before the user has seen the kind and can change it. A file that fits no kind is shown with what each reader said about it and is left out of the run.
4. **Answer that kind's questions.** The fields of today's two screens, unchanged in meaning, shown for the kinds in the pick. A daily file is never asked for a time zone; an intraday file is never asked for a date format.
5. **Preview, import, report.** Each kind keeps its own preview and its own rules. One report at the end lists every file with what was stored.

## 3. How a file's kind is told

In Rust, read-only, from the header row and the first 64 data rows, with the column readers the two importers already have (`build_header_map`, `detect_columns`, `detect_bar_columns`):

| What the file shows | Kind |
|---|---|
| A time column whose values carry a time of day, with open, high, low and close | 1-minute bars (the bar importer still checks the spacing and refuses another bar size, as today) |
| A time column whose values carry a time of day, with a price and no open, high, low, close | Ticks |
| A date with no time of day, with open, high, low and close | Daily bars |
| A time of day that is `00:00:00` on every row read, one row per symbol and date | Not decided, with the reason "daily rows with a midnight time". The daily importer reads a date only and refuses such a file today (E7) |
| Anything else, or two kinds fit | Not decided: the user chooses, or the file is left out |

The rule reads values, not only column names, because a column called `timestamp` can hold a date or a date and a time. It names no market and no exchange.

## 4. What does not change

- The stores, the file formats, the settings keys and the import rules of both kinds.
- The existing commands. The new screen calls them as the old screens do. One command is added: a read-only `inspect_import_files` that returns each file's kind, its reason and its columns.
- Undo and recovery of a daily import. An intraday import still has none.
- Sources that plugins bring (Bhavcopy and the like). This screen is for files the user picks.
- Other bar sizes. A 5-minute file is still refused in the bar importer's words.

## 5. Phases

| Phase | What | Checked by |
|---|---|---|
| N1 | Detection: the rule of section 3 as a pure Rust function and the read-only command, with fixtures (cuts of the owner's BTCUSD ticks and BANKNIFTY 1-minute files, a daily file in each date format the daily importer reads, a midnight-stamped daily file, a file with no time column, a file that fits two kinds) | Exact kind and reason for every fixture; no file is opened for writing |
| N2 | The screen: File > Import Data with the pick, the detected kind, "Read as", and today's two forms as its two panels, running today's commands. The two old entries stay | Renderer tests; the owner imports one daily and one intraday file from the new screen on Windows |
| N3 | Shared parts: one exchange field, one report, and a pick that mixes kinds run as groups, one kind after the other | Renderer tests; a mixed pick on Windows |
| N4 | The two old menu entries and palette entries go; the documents are updated | The owner's word after N3 |

Each phase is one pull request and can stop there. After N2 the owner already has the one screen; N3 and N4 tidy up.

## 6. Defaults that wait for the owner

| # | Question | Default |
|---|---|---|
| E1 | What is the entry called, and what happens to the two old ones? | "Import Data" in the File menu. The old entries stay until N4 |
| E2 | May one pick hold daily and intraday files together? | Yes. They run as groups, daily first, each with its own questions |
| E3 | Is a detected kind ever imported without being shown? | No. The kind and its reason are always shown, with "Read as" |
| E4 | Does an intraday import get an undo here? | No. That would be a design of its own |
| E5 | Do other bar sizes (5-minute and so on) come with this? | No. They stay refused as today |
| E6 | Does the core offer an exchange name first? | No. The field starts empty unless a plugin supplies a name, as the daily screen does today |
| E7 | Should a daily file whose dates carry `00:00:00` be read as daily? | Not in this design. It stays refused, and the screen says why. Reading it would change a rule of the daily importer |

## 7. Risks

- **A wrong guess stores data in the wrong place.** Kept small by E3: the kind is shown before anything is stored, and both importers refuse a file that does not fit their columns. A daily file read as 1-minute bars is refused by the spacing check.
- **The daily importer is old and large** (about 3,200 lines with recovery). This design does not touch its rules; N2 only opens it from another place.
- **Two forms in one window can be long.** N2 shows a panel only for the kinds in the pick.

## 8. Out of scope

A column-mapping editor like AmiBroker's format files, new bar sizes, new file types, downloads and feeds, and any change to how either kind is stored.
