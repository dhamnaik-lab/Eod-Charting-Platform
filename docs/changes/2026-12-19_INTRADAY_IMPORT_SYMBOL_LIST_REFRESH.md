# The Symbol List After an Intraday Import (19 December 2026, IST)

**Branch:** `fix/intraday-import-symbol-list`, cut from `main @ aeb58cf` (PR #289 merged).
**Status:** open as a pull request. **Not seen on Windows.**
**Why:** on 19 December 2026 the owner wrote that he had imported one CSV file of about 350 MB of BTCUSD ticks, that the import succeeded, and that nothing changed on BTCUSD and no other symbol showed. He sent no report or screenshot with it, so which database and which exchange name the import used is not known.

## What was checked

His own file of that size (the BTCUSD month he sent on 18 December, 364,498,746 bytes, 6,929,012 trades) was imported in the Rust test harness through `run_intraday_csv_import`, the function the dialog's command calls, after a one-day file of the same symbol, with the exchange name CRYPTO and UTC, as in his test database:

| Step | Result |
| --- | --- |
| One-day file | 328,373 rows stored, 1,440 1-minute bars |
| Month file after it | 6,929,012 rows read, 6,600,639 stored, 328,373 skipped as duplicates, 0 rejected, 25 day files written, 37,382 1-minute bars; about 4 seconds and 88 MB of memory in the container |
| Symbol query | BTCUSD on CRYPTO with its last time on 26 October |
| Newest pages of 1m, 5m, 1h, 10s, 100t and 1t | all end on 26 October |

So the import and the read are right for this file in this order. The cause of what he saw was not in the Rust code.

## What was wrong

After an intraday import the side panel's symbol list was not read again. The list is read when the panel is first shown for a database and when its search text or its filter changes. The chart store's reaction to an import read the statistics and the open charts again, and a comment there said that the symbol list was read too. It was not: `reloadChartData` calls `refreshSnapshot` without `refreshSymbolBrowser`. So after an import:

- a symbol the import brought, or the same symbol under another exchange name, did not show in the list;
- a listed symbol kept the last date it had before the import.

Typing in the list's search box, changing its filter or opening the database again showed the right list.

A second, smaller fault sat beside it: `refreshSnapshot` wrote back the symbol list it held when it started, also when it had not read the list. A list read while it waited for the statistics was replaced by the older one.

## What changed

- [chartStore.ts](../../src/store/chartStore.ts): after an intraday import the store calls `refreshSymbolBrowser()` when the list was read for the open database. A list that was never read is read when the panel is first shown, as before.
- [chartRuntimeController.ts](../../src/features/workspace/chartRuntimeController.ts): `refreshSnapshot` leaves `symbolBrowserItems`, `symbolBrowserLoadedDatabasePath` and `isSymbolBrowserLoading` alone unless it read the list itself. Its comment no longer says that the list is read.
- [intradayImportEvents.ts](../../src/features/intraday/intradayImportEvents.ts): comment only.

No Rust file changed. Nothing about what is stored or read changed.

## Tests

[intradayImportRefresh.test.ts](../../src/store/__tests__/intradayImportRefresh.test.ts) runs the real chart store against a desktop API that answers from memory:

1. After an import the list is asked for again, and a snapshot refresh that ends later keeps the new list.
2. An open 1-minute chart of a symbol that held one day reads again and shows the newly imported days; its daily bars are read again too.
3. A list that was never read for the database is not read.

Each half of the fix was taken out once and the first test failed each time; with the chart's re-read taken out the second test failed.

| Check | Result |
| --- | --- |
| `npm run typecheck:renderer` | PASS |
| `npm test` | PASS, 3,200 passed and 1 skipped (3 new) |
| `npm run build:renderer` | PASS |
| `git diff --check` | PASS |
| The owner's month file through the import and the read, in the harness | PASS, figures above |

## Limits

- What the owner saw is explained for the symbol list only. An open intraday chart reads again after an import in the store test, and this was not seen in a real window. If his chart of BTCUSD kept its old days, the import report of that run is needed: the exchange name, and the rows stored, skipped and rejected.
- The same list is not read again after a daily import either. That is older behaviour and is not changed here.
- The list is read whole again after each intraday import run that stored a file. An earlier profile on a database of 28,206 symbols saw other reads wait 1.07 to 1.29 seconds while such a listing ran.
