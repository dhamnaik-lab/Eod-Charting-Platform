# Load & Validate slowdown: BSE master matching · 22 December 2026 IST

Found during native Windows acceptance of the [CA-08 plan](2026-12-22_IST_CA_08_WINDOWS_ACCEPTANCE.md) on the actual database, portable build `20261222.163550`.

## What was seen

- Load & Validate had 11,322 price checks to do. The first batch of 500 took 3.6 seconds to scan, and the next batch started about 11 minutes later.
- The run was cancelled after 17 minutes 14 seconds, with 500 of 11,322 processed.
- On 18 December 2026, before CA-02B, four complete runs took 219 to 255 seconds for all 23 or 24 batches.

## Cause

After each batch the exact-ID read verifies every notice again. For a BSE notice, `master_observations` compares it with the retained BSE identity-master captures (11 captures of 5,120 to 5,171 rows on this PC). It counted duplicates by reading the whole capture for **every** row, before checking whether the row named the notice. The cost was the square of the capture size, for every BSE notice. Automated tests used captures of one row, so they did not show it.

## Fix

Duplicates are now counted only for complete rows that name the notice. The conditions are the same three as before, joined by "and", so the result is the same. No rule version, fingerprint input, stored value or user interface changed.

- Changed: `src-tauri-shell/src/database/corporate_action_imports/event_date_identity.rs`.
- Two tests added: duplicate and incomplete rows are still left out; and matching against 12 captures of 6,000 rows stays fast.

## Evidence

Measured with a temporary test, since removed, on a read-only snapshot and the real captures (unoptimized test build):

| Measure | Before | After |
| --- | --- | --- |
| Matching one BSE notice against one capture | 611 ms | 1.0 ms |
| Rows matched for 12 real BSE notices, newest capture | 12 | the same 12 |
| Exact read of 500 BSE notices | not measured | 32 s |
| Exact read of 500 NSE notices | not measured | 22 s |

- `cargo test --lib corporate_action_imports::`: 632 passed, 0 failed, 20 ignored.
- `rustfmt --edition 2021 --check` on the changed file: PASS.
- Cargo ran directly from the worktree with `--target-dir` set to the shared project `target`, because the shared wrapper accepts only the main project folder.

## Not established yet

- The time in the rebuilt application. The owner's rebuild is needed, then a timed Full recheck and Load & Validate.
- The stages before the price checks took about 5 minutes in this run (loading, identity checks and finding reusable checks). This fix does not change them.
- Acceptance sections 5 to 18 have not been completed. They restart from section 5 on the rebuilt application, with a new baseline.

## Database state

After the cancelled run, ledger, approval, decision, revocation and settings queries matched the baseline taken before it. The run added 2 scan runs and 1,000 scan results, as designed. Raw `.eod` files were not hashed again after the run.

## Recovery

Revert this commit. Nothing stored depends on it.
