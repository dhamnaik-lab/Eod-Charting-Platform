# Tests: close the gap in the child-process lock fence · 23 December 2026 IST

Owner-approved and merged on `main @ 7ed17b56` ([PR #341](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/341)). Test code only; no production behaviour changed.

## Failure

`database::quotes::bulk_recovery::tests::range_retry_clears_only_the_matching_completed_intent` got `CANONICAL_PRICE_STORE_BUSY` instead of `CANONICAL_PRICE_STORE_INTERRUPTED` in GitHub Actions run 51395533856, attempt 1, step "Full Rust regression suite" (Linux). Attempt 2 of the same commit passed.

## Cause (likely, not reproduced)

- The first suspects, two tests in `database_deletion/tests.rs` that start children without the fence, are not the cause. That module is compiled only on Windows (`#[cfg(all(test, windows))]`).
- The only two tests that start a child on Linux are in `quotes.rs` and `live_feed_replay_tests.rs`. Both already use `spawn_test_child`.
- The `quotes.rs` test was running at the moment of the failure and finished 0.06 s later. The failing test has its own temporary lock folder, so a child holding a copy of its lock is the only explanation found.
- The fence from 5 December 2026 (Bound A / A4) assumed that a child has dropped its copies when `Command::spawn` returns. The Linux source (`fs/exec.c` and `kernel/fork.c`, read for v6.8 and v6.14) wakes the waiting parent in `exec_mmap`, before `do_close_on_exec` closes the copies.
- About 200,000 process starts on a local Linux 6.18 (WSL2) never showed the gap. The cause rests on the kernel source, the timing and ruling out other causes.

## Change

`src-tauri-shell/src/database/database_use.rs`:

- On Linux and macOS `spawn_test_child` adds a `pre_exec` step. The child closes its copies of open files before `exec`. The standard library then waits on a channel that stays open until `exec`, so `spawn` cannot return while a copy is open.
- The comment on `TEST_SPAWN_FENCE` no longer claims that the return of `spawn` is enough.

The failing assertion, the callers of the helper and the Windows-only tests are unchanged. No retry was added.

## Checks

Run on Windows on 23 December 2026:

- PASS: `rustfmt --edition 2021 --check src-tauri-shell/src/database/database_use.rs`
- PASS: `cargo test --locked -- database_use bulk_recovery database_deletion database::quotes live_feed_replay` with the shared `target`: 64 passed, 0 failed. This includes the test that failed on CI and every test that starts a child of the test program.

GitHub Actions run 51403542199 on the pull request (commit `3364f8c7`):

- PASS: all 8 pull request checks.
- PASS: full Rust suite on Linux x64: 1,920 passed, 0 failed, 37 ignored. This includes the test that failed and both tests that start a child on Linux.
- PASS: full Rust suite on Windows x64.
- PASS: `cargo check --tests` on Linux arm64 and Intel Mac.
- Not run: the tests that start a child on macOS.

## Limits

- Windows does not compile the new Linux and macOS code, so only CI checks it.
- The failure is rare, so one green CI run does not prove the fix. If the false busy returns with this change in place, the cause is something else.

Backup: `backups/pre_opencode_changes_20261223_233519_spawn_fence_gap` (in the worktree of this change).
