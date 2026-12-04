# Bound A small fixes and checks (5 December 2026, 01:50 IST)

Branch `fix/bound-a-small-fixes-20261205` from `main` `034b0c7`. Plan: [remaining implementation plan](../plans/2026-12-05_IST_REMAINING_IMPLEMENTATION_PLAN.md), Bound A. Code and test checks PASS; the owner rebuild and desktop checks (A8) are recorded below when done.

## A2: closing the Download Bhavcopy window stops the download

- `src/components/BhavcopyDownloadWindow.tsx`: `handleClose` now calls `requestBatchStop(api.cancelBhavcopyBatch)` while a batch is active, the same call as the Request Stop button. The store ignores it when no batch is active or a stop was already asked.
- Test: `src/components/__tests__/BhavcopyCloseStopsDownload.test.ts` (4 tests). The store stop states are already covered by `downloadRunState.test.ts`.

## A3: portable build keeps `Cargo.toml` line endings

- `package.json`: `tauri:build` now runs `node scripts/run-tauri-build.cjs --config tauri.conf.json`.
- `scripts/run-tauri-build.cjs` (new): runs `tauri build`, then puts the original `src-tauri-shell/Cargo.toml` bytes back only when the build changed nothing but line endings. A real content change is left alone.
- Test: `src/features/app/__tests__/runTauriBuild.test.ts` (5 tests).
- Slip found at the first rebuild try: the wrapper started the Tauri launcher through the Windows shell without quoting its path, and this project's path has a space, so the build stopped at once (nothing built, nothing changed). Fixed in a second commit: the launcher and arguments are quoted (`shellQuote`), with a test; the real wrapper then ran `tauri build --help` from the project and left `Cargo.toml` unchanged. Backup: `backups/pre_opencode_changes_20261205_015036_boundA_a3_quote_fix`.
- Not proven: that the Tauri tool is what rewrites the file. A8 compares the `Cargo.toml` SHA-256 before and after the rebuild.

## A4: flaky `CANONICAL_PRICE_STORE_BUSY` quote tests

- Cause: on Linux and macOS `File::try_lock` is `flock`, which belongs to the open file description. While `Command::spawn` runs, the child holds a copy of every open descriptor of the test process until `exec`. A test thread that released a coordination lock and took it again in that window saw a false busy. Windows locks do not behave this way, so it only failed on the Linux CI job.
- Fix (tests only, `#[cfg(test)]`): `database_use.rs` adds `TEST_SPAWN_FENCE`, a read-write lock. `acquire_in` and `canonical_access::acquire_lock` take it shared for each lock attempt. `spawn_test_child` takes it exclusively around `Command::spawn`. `quotes.rs` `nsr7_quote_lease_survives_an_interrupted_dual_store_write` starts its crash children through `spawn_test_child` (stdin null, stdout and stderr piped, as `output()` did). No production code changed.
- Test: `canonical_access::tests::bound_a4_lock_attempt_waits_until_a_test_spawn_drops_copied_descriptors`.
- Backup: `backups/pre_opencode_changes_20261205_012320_boundA_a4_spawn_fence`.
- Risk: the failure never happened on Windows, so the proof is repeated green runs of the Linux CI job on the PR.

## A5: missing holidays 2026-09-14, 10-02, 10-20, 11-10, 11-24

No write needed. `EOD DATABASE` and `New Database` both hold accepted official 2026 snapshots (NSE `holiday-master`, 20 rows; BSE circulars 20251212-8 and 20260112-8, 20 rows; accepted 11 and 12 November 2026) that contain all five dates (read-only check). Public holiday lists agree: Ganesh Chaturthi, Mahatma Gandhi Jayanti, Dussehra, Diwali Balipratipada and Guru Nanak Jayanti.

## A6: read-only findings on `EOD DATABASE` (no fix; fixes go to Bound C)

- 409 Rights are pending (348 NSE, 61 BSE). Only 1 is blocked by the 7-day previous-close limit (a 1997 row, 50-day gap). 381 are inside 7 days; 27 have no earlier local price. Of the 409, 395 have no ratio and no issue price, 13 have a ratio but no price, 1 has both. Missing Rights terms, not the 7-day limit, keep them pending.
- NSE corporate-action `HTTP 403`: the fetch loads the NSE actions page with a plain client and a fixed user agent, then calls the API. Likely the NSE bot filter refusing a non-browser client; not proven.
- BSE `invalid HTTP header parsed`: the Rust HTTP client rejects a malformed BSE response header. `bse_browser_fallback.rs` already recovers this case for Bhavcopy.
- "68 existing, 0 imported": `DownloadOutcome::AlreadyPresent` is returned when nothing was written because every row was already stored. Probably normal for a repair that finds nothing missing; not proven.

## Checks

- `rustfmt --edition 2021 --check` on the three Rust files: PASS.
- Focused Rust: 3 database_use tests PASS. Quote and lock tests (63) PASS in 5 repeated runs. Full Rust suite 1,564 passed, 0 failed, 35 ignored.
- Typecheck PASS. Full Vitest 304 files passed, 1 skipped; 2,315 tests passed, 1 skipped; no `tmp/` paths in the log.
- Logs: `tmp/fixtures/boundA/`.
- Backups: `backups/pre_opencode_changes_20261205_011104_boundA_a2_a3_docs` (a first attempt `..._011043_...` copied 0 files and is empty).
