# Daily update no longer waits for the adjusted store · 23 December 2026 IST

After a daily quotation update, the adjusted store is now refreshed in the background. The owner chose this over an inline refresh with progress and over refreshing only the imported instruments.

**Status:** implemented on branch `claude/laughing-spence-fbd476`. No check, test or timing had been run when this record was written.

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

- Charts and scans still check each adjusted file before use. An instrument not refreshed yet is stale: a chart calculates it from raw prices, and an adjusted native scan falls back to TypeScript if any of its instruments is stale.
- An adjusted file and its bookkeeping row are now changed under one lock. Before, two overlapping refreshes of one instrument could pair one's file with the other's row; after a split the size is unchanged, so an out-of-date file could have passed as fresh. Symbol merges can still overlap a refresh, because they do not take the permit; this lock covers them.
- Raw `.eod` files, Bhavcopy durability, the two-worker cap and the approval workflow are unchanged.

## Not changed

Manual Import, its Undo and deleting quotations by date still run the full sync inline.

## Files

- Backend: `src-tauri-shell/src/bhavcopy/mod.rs`, `database/adjusted_eod.rs`, `database/price_store_operation_lock.rs`, `database.rs`.
- Interface: `src/plugins/india-bhavcopy/bhavcopyStore.ts`, `components/BhavcopyDownloadWindow.tsx`, `src/components/BinaryEodParityDialog.tsx`, `src/platform/`, `src/types/desktop.ts`.
- Tests: `database/adjusted_eod/ca03_tests.rs`, `price_store_operation_lock.rs`, `adjustedRefresh.test.ts`, `AdjustedEodStoreUi.test.ts`.

## Timing on a copy

The ignored test `daily_refresh_timing_on_marked_copy` marks 8,518 instruments of a database copy as stale, then measures how long the update waits and how long the refresh takes. It refuses a folder without the file `DISPOSABLE_ADJUSTED_TIMING_COPY`. Result: not measured yet.

## Remaining

1. Run the checks and the timing.
2. After the owner's rebuild, one daily update in the application.

- **Backups (in the worktree `.claude/worktrees/remove-entire-0e8ecf/backups`):** `pre_opencode_changes_20261223_105717_adjusted_background_refresh`, and `..._adjusted_background_refresh_progress_doc` for the progress table.
- **Recovery:** revert this change. No stored format changed.
