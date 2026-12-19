# Charts and the Symbol List After an Intraday Import (19 December 2026, IST)

**Branch:** `fix/intraday-import-symbol-list`, cut from `main @ aeb58cf` (PR #289 merged).
**Status:** open as a pull request (PR #290). **Not seen on Windows.**
**Why:** on 19 December 2026 the owner wrote that he had imported one CSV file of about 350 MB of BTCUSD ticks, that the import succeeded, and that nothing changed on BTCUSD and no other symbol showed. Asked whether the chart itself still ended on 2 October, he answered yes, and that after his next rebuild, which starts the app again, the chart showed all the imported dates. His screenshot of that is a daily chart of BTCUSD with 26 bars from 1 to 26 October.

## What was checked

His own file of that size (the BTCUSD month he sent on 18 December, 364,498,746 bytes, 6,929,012 trades) was imported in the Rust test harness through `run_intraday_csv_import`, the function the dialog's command calls, after a one-day file of the same symbol, with the exchange name CRYPTO and UTC, as in his test database:

| Step | Result |
| --- | --- |
| One-day file | 328,373 rows stored, 1,440 1-minute bars |
| Month file after it | 6,929,012 rows read, 6,600,639 stored, 328,373 skipped as duplicates, 0 rejected, 25 day files written, 37,382 1-minute bars; about 4 seconds and 88 MB of memory in the container |
| Symbol query | BTCUSD on CRYPTO with its last time on 26 October |
| Newest pages of 1m, 5m, 1h, 10s, 100t and 1t | all end on 26 October |

So the import and the read are right for this file in this order, which fits what he saw after starting the app again. Both faults were in the renderer.

## What was wrong

### 1. A daily chart kept the bars it had before the import

The desktop bridge ([tauriDesktop.ts](../../src/platform/tauriDesktop.ts)) keeps the answers of `getEodData` and drops them after a command that changes prices (`MUTATING_EOD_COMMANDS`) and on the backend's `db:changed` event. The intraday commands were left out of that list on purpose, and two bridge tests said so ("does not treat an intraday import as a change to end-of-day prices"). That was wrong since phase I6: a symbol with no daily file of its own has its daily bars built from intraday data, and `get_eod_data` answers from that built file. An intraday import rebuilds the file, sends no `db:changed`, and the chart store's reload then asked the bridge for the daily bars and got the answer kept from before the import. The D, W, M, Q and Y charts of such a symbol showed the old days until the app was started again.

The same held after "Rebuild bars", a save of the spike filter, a save of the Intraday settings and a delete of a symbol's intraday data, which all can write or remove built daily files.

### 2. The side panel's symbol list was not read again

The list is read when the panel is first shown for a database and when its search text or its filter changes. The chart store's reaction to an import read the statistics and the open charts again, and a comment there said that the symbol list was read too. It was not: `reloadChartData` calls `refreshSnapshot` without `refreshSymbolBrowser`. A symbol the import brought, or the same symbol under another exchange name, did not show, and a listed symbol kept its old last date.

Beside it, `refreshSnapshot` wrote back the symbol list it held when it started, also when it had not read the list. A list read while it waited for the statistics was replaced by the older one.

## What changed

- [tauriDesktop.ts](../../src/platform/tauriDesktop.ts): `import_intraday_csv`, `save_intraday_settings`, `save_intraday_spike_filter`, `rebuild_intraday_bars` and `delete_intraday_data` are added to `MUTATING_EOD_COMMANDS`, so the kept daily answers are dropped when one of them returns. The intraday reads, the preview, the cancel and the price step are not.
- [chartStore.ts](../../src/store/chartStore.ts): after an intraday import the store calls `refreshSymbolBrowser()` when the list was read for the open database. A list that was never read is read when the panel is first shown, as before.
- [chartRuntimeController.ts](../../src/features/workspace/chartRuntimeController.ts): `refreshSnapshot` leaves `symbolBrowserItems`, `symbolBrowserLoadedDatabasePath` and `isSymbolBrowserLoading` alone unless it read the list itself. Its comment no longer says that the list is read.
- [intradayImportEvents.ts](../../src/features/intraday/intradayImportEvents.ts): comment only.

No Rust file changed. Nothing about what is stored or read from disk changed.

## Tests

- [intradayImportDailyChart.test.ts](../../src/store/__tests__/intradayImportDailyChart.test.ts) runs the real chart store on the real bridge, with only the backend's answers faked: a daily chart of a symbol holds one day, the import adds days, and the chart shows them. Without the bridge change this test fails the way the owner's chart did: no daily read reaches the backend after the import.
- [intradayDailyCacheBridge.test.ts](../../src/platform/__tests__/intradayDailyCacheBridge.test.ts), 13 tests: a daily answer is kept until prices change; it is read from the backend again after each of the five commands; it is kept after each of seven commands that change no daily bar.
- [intradayImportRefresh.test.ts](../../src/store/__tests__/intradayImportRefresh.test.ts), 3 tests on the real store with a desktop API that answers from memory: the symbol list is asked for again and a snapshot refresh that ends later keeps it; an open 1-minute chart reads again and shows the newly imported days; a list never read for the database is not read.
- The two older bridge tests that asserted the opposite of fault 1 are removed; the 13 tests above take their place.

Each part of the fix was taken out once and its tests failed.

| Check | Result |
| --- | --- |
| `npm run typecheck:renderer` | PASS |
| `npm test` | PASS, 3,212 passed and 1 skipped (17 new, 2 removed) |
| `npm run build:renderer` | PASS |
| `git diff --check` | PASS |
| The owner's month file through the import and the read, in the harness | PASS, figures above |

## Limits

- Nothing was seen in a real window. The owner's check is one intraday import with a daily chart of the symbol open: the chart should show the new days without starting the app again.
- Not checked: a save of the Intraday settings that changes only "Daily charts read". The bridge now drops the kept answers after it, but the settings dialog has open daily charts read again only when the save built or removed a daily file. Not changed here.
- The symbol list is not read again after a daily import either. That is older behaviour and is not changed here.
- The list is read whole again after each intraday import run that stored a file. An earlier profile on a database of 28,206 symbols saw other reads wait 1.07 to 1.29 seconds while such a listing ran.
