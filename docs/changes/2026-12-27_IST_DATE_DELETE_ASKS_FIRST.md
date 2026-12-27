# A delete by date asks first, for every exchange — 27 December 2026 IST

Branch `claude/date-delete-asks`, from `main @ 1bfc453f`. In the draft pull request [#420](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/420). Tested in the application, build `20261227.141338`. Not merged. TypeScript only; no Rust was changed.

## Why

In Database > Data Tools > Quote Editor, mode "All Symbols / Date Tools", Delete asked for a confirmation only when the exchange was ALL. With one exchange, for example NSE, it deleted a date, or a whole range of dates, for all its symbols at once, with no question and no undo. Found while testing pull request #418; it was so before that change.

## What changed

- **Delete asks in this mode for every exchange,** in the same confirmation window as before. Cancel deletes nothing.
- **The question names** the exchange, the date or the range and, for one date, the number of quotations in the list. A range is never loaded, so it has no number; the question says that it covers all symbols on every date in the range.
- With ALL, the question still lists the exchanges, and now has the number too.

The text is in `buildDateDeleteConfirmation` (was `buildAllExchangeDeleteConfirmation`) in `src/features/quoteEditor/quoteEditorExchangeScope.ts`. The question is asked in `src/components/QuoteEditorDialog.tsx`.

## Not changed

What is deleted, the mode "Single Symbol / Date Range", which still does not ask, and a date without quotations, which still says that there is nothing to delete.

## Checks

| Check | Result |
| --- | --- |
| Renderer typecheck (`tsc -p tsconfig.json --noEmit`) | PASS |
| Whole renderer suite | PASS: 532 files and 5,075 tests, 1 skipped, after joining `main @ cb3cbffa` |
| Rust checks | Not run: no Rust was changed |
| In the application | PASS, see below |

Eight tests are new: seven in `quoteEditorDateDeleteAsks.test.tsx`, which press the Delete button of the window, and one in `quoteEditorExchangeScope.test.ts` for the text.

Backup, in the worktree `sweet-torvalds-ea95a4`: `backups/pre_opencode_changes_20261227_134044_date-delete-asks`.

## Test in the application — 27 December 2026 IST

Portable build `20261227.141338` from `eb3d1e86`, `EOD Chart.exe` SHA-256 `DF890E88DE4178CEF3B5433A857D8B584B61019FCF69394D7A979D5411E025D0`. The test ran on a copy of "New Database" (14,384 price files, 2,537,528 quotations) with its own profile. The owner's databases and profile were not opened. The dates in all price files of the copy were read before and after.

| Check | Result |
| --- | --- |
| 1. One date, then Cancel | PASS: the question names 2026-12-04 and NSE with 3600 quotations, BSE with 5025, NSE-INDEX with 137 and ALL with 8906. Each number is the number in the price files. The editor says "Delete cancelled." |
| 2. A range, then Cancel | PASS: the question names NSE and 2026-12-02 to 2026-12-04, and says that it covers all symbols on every date in the range |
| After all five Cancels | PASS: no quotation was lost or added in any price file |
| 3. Confirm NSE on 2026-12-04 | PASS: "Deleted 3600 quote(s) on 2026-12-04 across NSE.", after 10.8 seconds. Exactly these 3,600 quotations are gone, and nothing else |

Nine NSE symbols had only that one quotation, so their price files are gone too, as before this change.

**Not tested in the application:** a confirmed delete of a range or on ALL. This change does not touch what they delete. The 10.8 seconds are for this small copy, which had no adjusted price files yet; the owner's own database can take longer.

**Where it was built:** in the worktree `sweet-torvalds-ea95a4` with its own `target` folder, approved by the owner, because another tool was working in the main folder. That `target` folder is removed. The portable app of the main folder was not replaced. The first build ran out of memory; it worked with `CARGO_BUILD_JOBS=2`.
