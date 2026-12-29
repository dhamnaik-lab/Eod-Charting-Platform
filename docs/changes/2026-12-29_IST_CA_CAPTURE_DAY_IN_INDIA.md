# Event-date identity: the capture day is the day in India — 29 December 2026 IST

Follows a review of an outside audit report of the [CA-02A reader](../../src-tauri-shell/src/database/corporate_action_imports/event_date_identity.rs).

## The fault

A notice is dated proof only when it was captured on or before its ex-date. Capture times are saved in UTC, and the reader took the day from the saved text. Ex-dates are days in India. So a notice captured from 00:00 to 05:29 on the day after its ex-date counted as captured on the ex-date. Captures of the BSE master in those hours proved the day before.

## What changed

| Item | Now |
| --- | --- |
| Capture day of a notice, of the NSE symbol-change file and of a BSE master | The day in India. A plain day without a time is kept. A time whose zone is unknown, or with other text after it, is not evidence |
| An older evidence table without `id` or `import_id` | No evidence, as for the other missing columns. Before, it was an error |
| Comment on repeated rows of a BSE master | It said a repeated ISIN is left out. That was never so, and must not be: an ordinary line and its T+0 line share one ISIN |

New tests: both sides of midnight in India for a notice, a notice after midnight, a BSE master captured after midnight, a rename chain at and above the limit of 64 names (official and local), a circular rename chain, two lines with one ISIN, and the older table.

**The limit of the rename chain was right.** The audit report, and the first review of it here, said that the chain can hold 65 names. It cannot: each link adds at most one new name. The code is unchanged, and a test now holds it. A chain cut at the limit ends as `CONFLICTING`, never as complete.

## Effect on the saved data

21 saved NSE records, all collected between 00:00 and 05:29 on the day after their ex-date, are no longer proof. For 14 notices it was the only proof, so their identity now reads "missing evidence": 12 dividends (8 approved) and 2 informational notices. The other 7 have an earlier capture and stay verified.

**Correction:** the first count here said 22 records, one of them a pending rights notice (RELTD, import 496). That record is a backfill, which was never proof, so nothing changes for that notice.

Nothing approved is changed: a determination is made on each read and is not stored. Of the approvals, only the one for rights uses it.

## Not changed

- The India rules and their version `CA_EVENT_DATE_IDENTITY_V2`. The evidence dates are part of the input fingerprint, so a changed day gives a changed fingerprint.
- Saved capture times stay in UTC.
- **The same fault is still in one other place:** the face value of a rights notice, `nse_notice_face_value` in [rights_demerger.rs](../../src-tauri-shell/src/database/corporate_action_imports/rights_demerger.rs), takes the first ten characters of `captured_at`. The owner decided on 29 December 2026 not to correct it now.

## Checks

- `rustfmt --edition 2021 --check` on both changed Rust files: PASS.
- `cargo test --manifest-path crates/eod-plugin-india-ca/Cargo.toml event_date_identity`: 17 passed, 0 failed.
- `cargo test --lib corporate_action_imports::` of the application: 653 passed, 0 failed, 20 ignored.
- Cargo ran from the worktree with `--target-dir` set to the shared project `target`, because the shared wrapper accepts only the main project folder. The test build of the application ran out of memory twice (4 GB free). It worked with `-j 1` and `CARGO_PROFILE_DEV_DEBUG=0`, which leaves out debug information for that run only. It also needs a `dist` folder; an empty one was made and removed.
- Both test runs were repeated on `main @ b3cc6917` with the same results. With 4 GB free, the test build of the application then also needed smaller code units: `cargo rustc -j 1 --lib --profile test -- -C codegen-units=128`.

**In the application:** PASS. The owner's portable build `20261229.222128` from `861e741a`, `TickAnvil.exe` SHA-256 `4282B4C3C53F44588B67FDB2EFA3A9BD888CD63C66D3C82DCF031D5EA4B5D054`, on a copy of the database with a profile of its own. The app read all 22 notices as described above: 14 "missing evidence" with the capture day in India, 7 verified by an earlier capture, and RELTD "missing evidence" as before. The results came from the app's own exact-ID read; the Details panel was not looked at, and nothing was approved. The files at the top of `EOD DATABASE` had the same size and time before and after. Evidence, in the main folder: `tmp/fixtures/ca-capture-day-app-test-20261229`.

## Remaining

Merged on `main @ ab31e14e` ([PR #443](https://github.com/dhamnaik-lab/TickAnvil/pull/443)); all eight of its checks passed.
Built and tested in the application on 29 December 2026. Nothing is left to do for this change.

Known limits, left as they are:

- The face value of a rights notice still uses the UTC day (see "Not changed"). Do not correct it without the owner's yes.
- The SHA-256 of a notice covers the JSON that the app builds from the fields it read, not the answer of the exchange. It shows that the saved row is unchanged, not what the exchange sent.
- The rights check "No symbol change is saved on or after the ex-date" sees only saved changes. Without a valid NSE symbol-change file it relies on local history alone.

## Backup and recovery

`backups/pre_opencode_changes_20261229_202050_ca_capture_day_ist` in the worktree `backtester-remaining-steps-227c2f`. To go back, revert the change; no stored data depends on it.
