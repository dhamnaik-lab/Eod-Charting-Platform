# The undo of an import removes the empty symbol — 2 January 2027 IST

Found in the [test of the decoupling drafts](https://github.com/dhamnaik-lab/TickAnvil/blob/claude/decouple-5b-market-money/docs/testing/2027-01-02_IST_CORE_DECOUPLING_APP_TEST.md), points 12 and 13, and older than those drafts. Branch `claude/undo-removes-empty-symbol`, from `main @ 50e05043`. The owner chose "Correct the undo" on 2 January 2027.

**State: draft. Not merged, not built for Windows and not seen in the application.**

## The fault

| | |
| --- | --- |
| What a user saw | An import of daily prices added a new symbol. The undo took its prices away and left the symbol in the list, without prices. The message said "removed 0 session-created symbol(s)" |
| Where | In a database that has adjusted price files. In a new database the symbol was removed |
| Why | After an import the app makes the adjusted price file of each changed symbol, and a row about it in `adjusted_eod_sync_state`. Before it removes a symbol, the undo looks for other uses of it in every table, and it took that row for one |

## What changed

`manual_import_recovery.rs`, `load_symbol_reference_set`: the table `adjusted_eod_sync_state` is left out of the search, as `instruments` and `eod_prices` are. One line of code.

The row and the adjusted price file need no step of their own. The refresh that follows each undo already removes both for a symbol that is gone.

## What stays as it was

- A symbol that something else uses is kept: a watchlist, a corporate action, an identity record.
- A symbol that got another series, an ISIN, a sector or a later name is kept.
- A symbol that still has prices is kept, and one that was there before the import is never touched.
- No table and no file changes its format.

## To know

- On `main` this has an effect for NSE only. For BSE and other markets the undo also needs the change of #501. The two changes stand in different places of the file and go together.
- Empty symbols that earlier undos left behind stay.

## Checks

| Check | Result |
| --- | --- |
| `rustfmt --edition 2021 --check` on both changed Rust files | PASS |
| New test `an_undo_removes_a_new_symbol_from_a_database_with_adjusted_price_files`, before the correction | FAILED as expected: 0 symbols removed, 1 kept |
| The same test after the correction. A new symbol, its adjusted price file and its row are gone; a symbol in a watchlist is kept | PASS |
| All tests of imports, undo and adjusted prices on Windows (filters `imports::tests`, `manual_import_recovery`, `adjusted_eod`, `manual_import`) | PASS (287 passed, 3 ignored) |
| The full Rust tests | NOT RUN here. GitHub runs them for the pull request |
| Together with the decoupling drafts | The branch merges with `claude/decouple-5b-market-money @ 69b798e2` without a conflict. The two were not tested together |
| A Windows build, and the application | NOT RUN |

## To look at in the application

On a copy of `EOD DATABASE`: import a small CSV with a new made-up NSE symbol and undo it. The message says "removed 1 session-created symbol(s)", and after a restart the symbol is not in the list. Do it again with the symbol in a watchlist: it stays.
