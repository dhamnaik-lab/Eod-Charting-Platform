# Daily update no longer waits for the adjusted store · 23 December 2026 IST

After a daily quotation update, the adjusted store is now refreshed in the background. The owner chose this over an inline refresh with progress and over refreshing only the imported instruments.

**Status:** implemented on branch `claude/laughing-spence-fbd476` (`dbfa47ae`), not merged. The checks passed and the timing was measured on a database copy. The rebuilt application has not been tested.

## Why

On the actual database (build `20261222.231552`) the update imported 8,927 prices and then spent 268 of its 530 seconds in a full incremental sync, at 80% and without a message. The raw price files had taken 5 seconds and their checkpoint 8. The sync rewrote 8,518 adjusted files and checked about 20,000 unchanged instruments.

Refreshing only the imported instruments would have saved about 50 seconds (estimate from the 70 to 77 seconds of a Sync with nothing to write), because most of the time is the rewriting itself.

## What changed

| Area | Behaviour now |
| --- | --- |
| Update | Charts are told about the new prices and the update is reported complete. Then the same incremental sync starts in the background. |
| Messages | The download window shows "Refreshing adjusted prices: X of Y." and a final line. The log keeps the start and the end. The Adjusted EOD Store panel shows the same text. |
| Runtime log | `adjusted-refresh-complete` with counts and `elapsedMs`, or `adjusted-refresh-failed`. |
| Other price writers | The refresh holds the price-store permit until it ends, as the update did. Downloads and Corporate Actions approvals are refused with the reason. |
| Sync, Full Rebuild, Retry | They now take the same permit, so they are refused during a refresh, and a download is refused during them. |
| Closing | Closing during a refresh or a Sync opens the existing "Prices are being saved" question. "Close now" keeps every finished file; the next update or Sync does the rest. |

## Safety

- Charts and scans still check each adjusted file before use. An instrument not refreshed yet is stale: a chart calculates it from raw prices, and an adjusted native scan falls back to TypeScript if any of its instruments is stale. Since 25 December 2026 the native scan calculates it from raw prices too ([change record](2026-12-25_IST_SCN_OUT_OF_DATE_PRICES.md)).
- An adjusted file and its bookkeeping row are now changed under one lock. Before, two overlapping refreshes of one instrument could pair one's file with the other's row; after a split the size is unchanged, so an out-of-date file could have passed as fresh. Symbol merges can still overlap a refresh, because they do not take the permit; this lock covers them.
- Raw `.eod` files, Bhavcopy durability, the two-worker cap and the approval workflow are unchanged.

## Not changed

Manual Import, its Undo and deleting quotations by date still run the full sync inline. Since 27 December 2026 Manual Import and its Undo refresh only the changed symbols ([change record](2026-12-27_IST_IMPORT_REFRESHES_CHANGED_SYMBOLS.md)).

## Files

- Backend: `src-tauri-shell/src/bhavcopy/mod.rs`, `database/adjusted_eod.rs`, `database/price_store_operation_lock.rs`, `database.rs`.
- Interface: `src/plugins/india-bhavcopy/bhavcopyStore.ts`, `components/BhavcopyDownloadWindow.tsx`, `src/components/BinaryEodParityDialog.tsx`, `src/platform/`, `src/types/desktop.ts`.
- Tests: `database/adjusted_eod/ca03_tests.rs`, `price_store_operation_lock.rs`, `adjustedRefresh.test.ts`, `AdjustedEodStoreUi.test.ts`.

## Timing on a copy

The ignored test `daily_refresh_timing_on_marked_copy` marks 8,518 instruments of a database copy as stale, then measures how long the update waits and how long the refresh takes. It refuses a folder without the file `DISPOSABLE_ADJUSTED_TIMING_COPY`.

The owner ran it on 23 December 2026 on a new copy of the acceptance test database, with a debug build:

| Measure | Result |
| --- | --- |
| Time the update waits for the refresh | 0 ms; before this change, the whole refresh |
| The refresh, now in the background | 352.9 s |
| Instruments | 8,518 written, 20,002 already current, 1 blocked, 0 failed |

So the update completes earlier by the length of the refresh. That length is 353 s in this debug build and was 268 s in the portable on the actual database. The refresh itself is not faster. The test times only the refresh step, not a whole daily update.

## Checks

The owner ran these on 23 December 2026, before the commit:

| Check | Result |
| --- | --- |
| `rustfmt --edition 2021 --check` on `bhavcopy/mod.rs` and `database.rs`, with their submodules | PASS |
| `cargo test --lib -- adjusted_eod price_store_operation_lock ui_thread` | 41 passed, 0 failed, 1 ignored (the timing test) |
| `npm.cmd run typecheck:renderer` | PASS |
| `vitest run src/plugins/india-bhavcopy src/components/__tests__` | 569 passed, 0 failed |

The full backend and renderer suites were not run. Cargo ran directly from the worktree against the shared `target`. A worktree without a `dist` folder needs a placeholder `dist/index.html`, or the Tauri test build stops.

## Remaining

After the owner's rebuild, one daily update in the application: it completes first, then the download window counts the refresh.

- **Backups (in the worktree `.claude/worktrees/remove-entire-0e8ecf/backups`):** `pre_opencode_changes_20261223_105717_adjusted_background_refresh`, `..._adjusted_background_refresh_progress_doc` for the progress table, and `..._adjusted_background_refresh_results` for these results.
- **Recovery:** revert this change. No stored format changed.
