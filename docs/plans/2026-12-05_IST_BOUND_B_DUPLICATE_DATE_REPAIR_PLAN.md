# Bound B: `EOD DATABASE` duplicate-date repair plan (B1, 5 December 2026, IST)

Owner decision: keep `EOD DATABASE` (5 December 2026). This is the B1 read-only plan from the [remaining implementation plan](2026-12-05_IST_REMAINING_IMPLEMENTATION_PLAN.md). Nothing was written to `EOD DATABASE`. B2 is a STOP for the owner's approval of every write named below.

## What is wrong (read-only scan of every `EOD DATABASE/eod_data/NSE/*.eod`)

| Measure | Value |
|---|---|
| NSE files with a date stored more than once | 89 (BSE, NSE_INDEX, BSE_INDEX: 0) |
| Dates stored more than once | 4,418 |
| Extra rows (the "6,107" in earlier notes) | 6,107 |
| Duplicate rows that are byte-identical | 0 (every copy has different prices) |
| Copies per date | 2 copies on most dates; up to 9 on one date |
| Years affected | 1995 to 2012, mostly 2001; no file has data after 2025-01-01 |
| Out-of-order rows | 0 (copies sit next to each other) |
| Sidecar `eod_binary_state` rows for these files | 89, all `VERIFIED` |
| Watchlist items on these symbols | 0 |
| Approved corporate actions on these symbols | 5 (stored as factors; not changed by a bar repair) |
| Size of the 89 files | 14,585,408 bytes |

Cause: early NSE archives listed more than one series of a security under the same symbol (for example EQ plus another market segment, partly-paid or rights lines). They were merged into one file. Each copy carries its own `prev_close` chain: in RELPETRO on 1995-09-07 one copy closes 18.95 and the next day's matching copy has `prev_close` 18.95, while the other copy runs 17.50 to 17.50. Example ESTL 2005-06-14: 54.25 and 4.45.

Effect today: charts draw two bars on one date (a zigzag), and the scanner's forward reader refuses these files ("duplicate or out-of-order date").

## Which row to keep (the rule)

For each duplicate date, walking forward through the file:

1. Keep the copy whose `prev_close` equals the close of the last kept row (same series continues). This decides 3,988 of 4,418 dates.
2. If several copies match, or none match, keep the copy whose close is nearest the last kept close; on a tie, the higher volume. This decides 428 dates.
3. If there is no earlier row (the file starts with a duplicate), keep the higher-volume copy. This decides 2 dates.

Check of the rule: after it, the `prev_close` chain breaks on about 5% of days, the same rate as clean files (SBIN 3.2%, WIPRO 3.1%, INFY 5.7%). The rule differs from the writer's normal "last row wins" on 2,798 dates, and from "highest volume wins" on 1,101 dates, so neither simple rule is safe.

Removed rows are not thrown away: every one is written to an evidence file with its symbol, date, full values and reason. No new symbols are made from them (the project rule forbids inventing identities).

## Writes (each needs the owner's yes at B2)

| # | Write | Where |
|---|---|---|
| W1 | Copy the 89 `.eod` files and `eod_binary_state.sqlite` (with `-wal`/`-shm` if present) with a SHA-256 manifest | `backups/pre_boundB_eod_dedupe_<IST timestamp>/` (the backup script skips `EOD DATABASE`, so a dedicated copy step is used) |
| W2 | Write the removed-row evidence (JSON and CSV) | the same backup folder, plus `tmp/fixtures/boundB/` |
| W3 | Rewrite each of the 89 files with one row per date: full synced temporary file, then replace (the Wave 5a path) | `EOD DATABASE/eod_data/NSE/<symbol>.eod` |
| W4 | Update the 89 sidecar rows (count, length, first and last date, mtime, verified time) through the existing state index code | `EOD DATABASE/eod_binary_state.sqlite` |

No change to `market-data.sqlite3` price rows (they are empty in binary mode), corporate actions, watchlists, settings or any other file.

## How it runs (B3 code, B4 run)

- One backend repair function with two modes: Preview (read-only counts, the rule's choices) and Apply. It takes the canonical writer lock (`CanonicalAccess::lock_writer_for_database`) and refuses to run during a download, a pending Bhavcopy recovery or an interrupted write.
- Reached from Maintenance Settings as "Repair legacy duplicate dates": Preview first, then a typed confirmation to Apply. No automatic run.
- Apply stops at the first failed file and reports which files were done; each file is replaced whole, so a file is either old or new, never half.
- Tests: rule cases (chain match, tie, no earlier row, 9 copies), sidecar update, refusal while locked, Preview writes nothing.

## Order of the run (B4)

1. Rebuild; desktop run on a copy of `EOD DATABASE` (ZIP or folder copy) first: Preview, Apply, recount.
2. On `EOD DATABASE`, app closed for W1, then the app opened for Preview and Apply after the owner's yes.
3. Counts before and after:
   - duplicate dates in NSE files: 4,418 to 0
   - rows in the 89 files: falls by exactly 6,107
   - every other `.eod` file and `market-data.sqlite3`: SHA-256 unchanged
   - sidecar: 89 rows match the new files
4. Open RELPETRO and ESTL charts: one bar per date. Run a scanner over one repaired symbol: no "duplicate" refusal.

## Rollback

App closed; copy the 89 files and `eod_binary_state.sqlite` back from the W1 folder and check every SHA-256 against the manifest. The owner's older ZIP copy of `EOD DATABASE` is a second fallback.

## Open questions for the owner

- None blocking. If the owner prefers, the removed series could later be split into their own symbols, but only with an audited identity mapping; that is not in this plan.
