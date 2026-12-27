# A delete by date asks first, for every exchange — 27 December 2026 IST

Branch `claude/date-delete-asks`, from `main @ 1bfc453f`. Not merged, not built and not tested in the application. TypeScript only; no Rust was changed.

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
| In the application | Not done yet |

Eight tests are new: seven in `quoteEditorDateDeleteAsks.test.tsx`, which press the Delete button of the window, and one in `quoteEditorExchangeScope.test.ts` for the text.

Backup, in the worktree `sweet-torvalds-ea95a4`: `backups/pre_opencode_changes_20261227_134044_date-delete-asks`.

## Checks in the application

After the next rebuild, on a copy of the database for step 3:

1. Choose NSE and one date, and press Delete: the question names NSE, the date and the number. Cancel: the list and the charts are as before.
2. Choose a range and press Delete: the question names NSE and both dates. Cancel.
3. Confirm once: only that date of that exchange is gone.
