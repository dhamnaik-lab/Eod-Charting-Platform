# CA-08 · Consolidated Windows acceptance for Codex · CA-02A to CA-08 · 22 December 2026 IST

One document for native Windows acceptance of the whole Corporate Actions workstream on the owner's actual EOD database. It replaces the per-phase checklists in the reports for [CA-02A](2026-12-21_IST_CA_02A.md), [CA-02B](2026-12-22_IST_CA_02B.md), [CA-02C](2026-12-22_IST_CA_02C.md), [CA-03](2026-12-22_IST_CA_03.md), [CA-04](2026-12-22_IST_CA_04.md), [CA-05](2026-12-22_IST_CA_05.md), [CA-06](2026-12-22_IST_CA_06.md) and [CA-07](2026-12-22_IST_CA_07.md). The [progress table](2026-12-22_IST_CA_PROGRESS.md) lists every branch and pull request.

Nothing in this document has been run. Every automated result so far comes from a Linux cloud workspace on generated or fixture data. **This document is the plan for the evidence that is still missing.** Report each step as PASS, FAIL, INCOMPLETE or NOT RUN, with the evidence file that supports it.

## 0. Ground rules and financial authorization boundaries

Allowed without further authorization: opening the actual database in the owner-built portable, every read-only screen, Load & Validate, Full recheck, the guided steps in Details, Sync Adjusted EOD, Retry refresh, the read-only SQL in section 2, file hashing, and closing and reopening the application.

**Not allowed unless the owner authorizes that exact step in writing for this run:**

- Approving, revoking or correcting any Corporate Action, or pressing Approve Ready.
- Saving or removing a mixed-history mapping (`apply_corporate_action_mixed_history_map`, `remove_corporate_action_mixed_history_map`) on the actual database.
- Enabling any automatic approval setting, any dividend route, or changing B1 or A1.
- Any identity correction, historical remediation or ledger edit.
- Fetch from Officials, unless the owner wants the day's official collection included; record it separately if so.
- Full Rebuild of the adjusted store (it rewrites every derived file; Sync is enough for acceptance).
- Any SQL that is not a `SELECT`, and any direct edit of a `.eod` file.

Failure scenarios that damage or fill storage (low disk, killing the process during a write, corrupting a file, wrong database folder) are run **only on a copy** of the database on a separate disk location, never on the actual database. Label that evidence `COPY`.

Stop and report at once if a raw `.eod` hash differs, if any ledger, approval, receipt or decision row changes outside an authorized step, or if the application targets a database other than the one recorded in step 1.2.

## 1. Environment record

1. Portable executable path, SHA-256, build number and build time. The owner builds the portable; do not build a release or portable here.
2. Database folder path, SQLite file SHA-256 before the run, and the database instance id (query Q1).
3. Git commit of the build, and which pull requests it contains.
4. Windows version, free space on the database disk, and whether the adjusted store exists.
5. Evidence folder: `tmp/fixtures/ca-08-native-<build>/`. Keep every query result, screenshot and hash list there.

## 2. Baseline queries (read-only)

Run with a read-only SQLite connection before the first step and again at the end. Save each result as CSV.

```sql
-- Q1 database identity
SELECT database_instance_id FROM corporate_action_history_metadata WHERE singleton_id = 1;

-- Q2 row counts
SELECT 'corporate_actions' t, COUNT(*) n FROM corporate_actions
UNION ALL SELECT 'corporate_action_imports', COUNT(*) FROM corporate_action_imports
UNION ALL SELECT 'corporate_action_import_decisions', COUNT(*) FROM corporate_action_import_decisions
UNION ALL SELECT 'corporate_action_revocations', COUNT(*) FROM corporate_action_revocations
UNION ALL SELECT 'corporate_action_import_evidence', COUNT(*) FROM corporate_action_import_evidence
UNION ALL SELECT 'corporate_action_import_closures', COUNT(*) FROM corporate_action_import_closures
UNION ALL SELECT 'corporate_action_scan_results', COUNT(*) FROM corporate_action_scan_results
UNION ALL SELECT 'scan_runs', COUNT(*) FROM scan_runs
UNION ALL SELECT 'instruments', COUNT(*) FROM instruments
UNION ALL SELECT 'instrument_identity_history', COUNT(*) FROM instrument_identity_history
UNION ALL SELECT 'instrument_isin_history', COUNT(*) FROM instrument_isin_history
UNION ALL SELECT 'adjusted_eod_sync_state', COUNT(*) FROM adjusted_eod_sync_state;

-- Q3 ledger content (must be identical at the end)
SELECT id, symbol, exchange, effective_date, action_type, factor, adjust_volume, cash_amount, source
FROM corporate_actions ORDER BY id;

-- Q4 approval links and status (must be identical at the end)
SELECT id, exchange, symbol, ex_date, action_type, review_status, parse_status, factor, cash_amount,
       approved_corporate_action_id, approved_at
FROM corporate_action_imports ORDER BY id;

-- Q5 decisions and revocations (must be identical at the end)
SELECT * FROM corporate_action_import_decisions ORDER BY id;
SELECT * FROM corporate_action_revocations ORDER BY id;

-- Q6 pending counts by type and status
SELECT exchange, action_type, review_status, COUNT(*) FROM corporate_action_imports
WHERE approved_corporate_action_id IS NULL GROUP BY 1,2,3 ORDER BY 1,2,3;

-- Q7 settings rows this workstream may write
SELECT key, length(value) AS bytes, updated_at FROM settings
WHERE key LIKE 'read_time_date_map_v1:%'
   OR key IN ('adjusted_eod_last_sync_issues_v1','adjusted_eod_pending_refresh_v1','ca_validation_checkpoints_v1')
ORDER BY key;

-- Q8 automatic approval and policy settings (must be unchanged)
SELECT key, value FROM settings WHERE key LIKE '%auto%approval%' OR key LIKE '%dividend%' ORDER BY key;

-- Q9 adjusted store bookkeeping
SELECT exchange, COUNT(*), MAX(synced_at_utc) FROM adjusted_eod_sync_state GROUP BY 1;
```

Do not compare any count against a number in an audit or a report. Older audit totals are history, not expected values.

## 3. Raw quotation hash verification

1. Before the first step, write `raw-before.csv`: relative path, length and SHA-256 of every file under `<db>\eod_data\`.

   ```powershell
   Get-ChildItem "<db>\eod_data" -Recurse -File | ForEach-Object {
     [pscustomobject]@{ Path = $_.FullName.Substring("<db>".Length); Length = $_.Length;
       Sha256 = (Get-FileHash $_.FullName -Algorithm SHA256).Hash }
   } | Sort-Object Path | Export-Csv raw-before.csv -NoTypeInformation
   ```

2. Repeat as `raw-after.csv` after sections 5 to 11, and compare with `Compare-Object`. **Zero differences is required** for every Corporate Actions step. If the day's quotation update is part of the run, take the "before" list after that update, so quotation ingestion is separated from Corporate Actions.
3. Do the same for `<db>\eod_adjusted\` as `adjusted-before.csv` and `adjusted-after.csv`. Differences here are expected only for instruments a Sync or Retry refresh reported as written; list them against the sync report.

## 4. Engineering checks on Windows

Use the shared Cargo wrapper, Preview then Run, and run serially.

1. `rustfmt --edition 2021 --check` on the Rust files changed by the pull requests in the build.
2. `scripts/Invoke-EOD-SharedCargo.ps1 -CargoAction test` with, in turn: `@('--lib','corporate_action_imports::')`, `@('--lib','adjusted_eod')`, `@('--lib','validation_plan')`, `@('--lib','mixed_history')`.
3. India plugin crate tests through the shared target: `event_date_identity`, `event_price_window`, `mixed_history`, `dividend_eligibility`, `rights_demerger`, `validation_dependencies`, then the whole crate.
4. `npm run test -- src/plugins/india-ca src/components --maxWorkers=1`, `npm run typecheck:renderer`.
5. `scripts/validate-change.ps1 -Profile corporate-actions`, then `-Profile tauri`.
6. Record pass, fail and ignored counts as observed. Reference counts from the Linux run of the full stack on 22 December 2026 (not expected Windows totals): India plugin crate 145 passed; backend library 1878 passed and 35 ignored with one Windows-path test skipped on Linux; renderer 434 files and 3492 tests with 1 skipped.
7. One intermittent failure was seen once in CI in `nse_identity_imports` tests `i4_historical_reporting_*`, which this workstream does not touch. If it appears, re-run and record both results.

## 5. CA-02A · Event-date identity (read-only)

1. Load the saved queue. Confirm the table, totals and both approval previews look and count as before.
2. In Details, press **Retry verification** on: NSE CHOICEIN #46970, BSE CHOICEIN #46973, BSE SOBME #46975, DHARTI #46853, one BSE row on legacy code 507912, one TIL (505196) row, and one pre-2022 NSE event on a renamed symbol. Record identity status, reason, blockers, missing evidence and the input fingerprint.
3. Close and reopen the application. Repeat step 2. Every status and fingerprint must be identical.
4. No status is a correction instruction. Record, do not act.

## 6. CA-02B · Historical price window (read-only)

1. For the rows of 5.2 and for AVENIQUE, ANTARIKSH, NIRMA and one LKPFIN or GYFTR row, record the price-window status, the previous and ex-date quotations shown, and the route fingerprint.
2. Confirm a row waiting for a later quotation names the date needed and the latest bar.
3. Repeat after restart. Statuses and fingerprints must be identical for unchanged data.

## 7. CA-02C · Mixed-history ownership

1. Open Details for a TIL row and press **View disputed dates**. With no official files supplied, record how many dates differ and that each is disputed for lack of official evidence.
2. If the owner supplies the official BSE daily files for 16 April to 15 May 2026, run the preview through the bridge with those files and record each of the 18 dates as proven or disputed with its reason. **This preview never assigns a date by itself and saves nothing.**
3. Confirm TIL still stops with the existing conflict message in charts and scans, because no mapping is saved.
4. Saving a mapping on the actual database is outside this run unless separately authorized. If authorized: record Q7 before, save, confirm the chart reads the proven history on proven dates and omits quarantined dates, confirm TILPP and the T+0 line are unaffected, confirm both TIL raw files keep their hashes, then remove the mapping and confirm the earlier behaviour returns exactly.

## 8. CA-03 · Resilient adjusted synchronization

On the actual database:

1. Record adjusted status (instruments, synced, stale, missing, orphans) and Q9.
2. Press **Sync**. Record every count in the message: total, fresh, newly written, skipped empty, blocked, stale, missing, failed, and whether it stopped early.
3. Press **Sync** again with nothing changed. **Newly written must be 0** and no adjusted file may change (compare `adjusted` hash lists).
4. Confirm any blocked instrument (TIL is expected while it has no mapping) is named with its reason, and that the other instruments were synchronized.
5. Open a chart for a blocked instrument in adjusted mode and for a healthy one. The blocked one must show its error or raw basis, never an out-of-date adjusted series. Run a scan that includes a stale or missing instrument and record the message.
6. Close the application during a Sync (normal window close), reopen, Sync again. It must complete, and already written instruments must be reported fresh.
7. Compare raw hashes: zero differences.

On a `COPY` only:

8. Kill the process during a Sync, reopen, confirm status shows the unfinished instruments as stale or missing, Sync, confirm completion.
9. Point Sync at a copy on a nearly full volume. Confirm the run stops early with a storage reason, reports not-processed instruments, and removes no leftover file.
10. Delete one `adjusted_eod_sync_state` row with a SQLite tool on the copy, confirm that instrument reads as stale and is rewritten by the next Sync.

Retry refresh:

11. If Database Tools shows "waiting for a refresh retry", press **Retry refresh** and record the message. Q3, Q4 and Q5 must be unchanged by it.

## 9. CA-04 · Dividend verification (review only)

1. Press **Retry verification** on at least ten pending dividend notices across NSE and BSE: ordinary, interim, final, special, a percentage notice, a notice with two components, an "including" notice, a per-unit distribution, a pair of same-day notices, and one already approved.
2. For each, record the label, class, per-share cash, failed checks, same-day or repeated-notice ids, and that the route reads **not enabled**.
3. Confirm **no dividend becomes Ready**, B1 wording is shown, and Q3, Q4, Q5 and Q8 are unchanged.
4. Record label counts from a fresh snapshot of the sample. Do not compare them with any older count.

## 10. CA-05 · Rights and demerger (explanation only)

1. CENTRLROAD import 32772: press **Retry verification**. It must be on hold as premium-only, with no theoretical ex-rights calculation, and the stored number must not be presented as the issue price.
2. One rights notice with a stated issue price, if any exists: record the ratio, the issue price basis and the calculation; check the arithmetic by hand.
3. One approved demerger and one open demerger: record the saved value, that no value is proposed without evidence, and the hold reason. **The saved factor must be unchanged** (Q3).
4. Optional, if the owner supplies an official terms file: run the terms preview through the bridge, record the file SHA-256 and the preview, and confirm Q2 to Q5 and Q7 are unchanged (the preview stores nothing).

## 11. CA-06 · Incremental validation and performance

Follow the "Production performance checklist for Codex" in the [CA-06 report](2026-12-22_IST_CA_06.md). In short:

1. **Full recheck**: record time and the reused and checked-again counts (expect 0 reused).
2. **Load & Validate** with nothing changed: record time (expect 0 checked again).
3. Export the Pending table after each and compare status, reason and Ready set. They must be identical.
4. After the daily quotation update, Load & Validate: record how many were checked again and confirm two of them had a new bar near their ex-date.
5. Full recheck again and compare with step 4. Identical tables are required.
6. Report cold time, warm time and the measured improvement on this machine. Any difference between an incremental and a full table is a FAIL with the notice ids.
7. Q3, Q4 and Q5 unchanged; Q7 shows `ca_validation_checkpoints_v1` present.

## 12. CA-07 · Guided workflow

1. Confirm the three actions are unchanged: Fetch from Officials, Load & Validate, Approve Ready. Full recheck sits beside Load & Validate.
2. For one action of each situation (missing quotation, two price histories, identity, rights terms, demerger, saved adjustment, dividend policy hold, other hold), record the guided title, affected date, source, what stops it, next step and last check.
3. Press each offered step once. Confirm each result text, and that none changes Q3, Q4, Q5 or any raw file. **No guided step may approve.**
4. Keyboard access, Ctrl+F search, date controls, exchange and type filters and Advanced Maintenance must behave as before.
5. Cancel during Load & Validate: the queue must say it is incomplete and Approve must stay unavailable.

## 13. Restart testing

After sections 5 to 12, close the application, reopen it and confirm:

1. The same database is active (step 1.2) and the instance id is unchanged (Q1).
2. Identity, price-window, dividend, rights and demerger results for the rows already recorded are identical, including fingerprints, where the data did not change.
3. Load & Validate reuses checks recorded before the restart.
4. Adjusted status is as it was left; a second Sync writes zero files.
5. No pending approval confirmation survives the restart as an armed action.

## 14. Invariants to assert at the end

| Invariant | How to verify |
| --- | --- |
| Raw `.eod` quotations unchanged by every Corporate Actions step | Section 3, zero differences |
| Ledger history unchanged | Q3 identical |
| Approval links, status and receipts unchanged | Q4 and Q5 identical |
| Unknown historical attribution preserved | Q5 identical; no decision row rewritten |
| Database-instance targeting | Q1 identical; no step ran against another folder |
| No automatic approval | Q8 identical; zero new ledger rows |
| B1 dividend deferral in force | Section 9 step 3 |
| A1 shared-ISIN and settlement policy unchanged | TILPP and T+0 rows unaffected in sections 5 and 7 |
| No saved factor rewritten | Section 10 step 3 |
| Intraday unaffected | Open one intraday chart; confirm no Corporate Action adjustment is applied to intraday prices |
| Bhavcopy recovery and durability unaffected | Run the normal daily update once and confirm its usual completion |
| Only expected settings rows written | Q7 shows only the three keys of this workstream, and mapping rows only if section 7 step 4 was authorized |

## 15. Recovery steps

| Situation | Recovery |
| --- | --- |
| Adjusted store looks wrong or incomplete | Sync again. It is safe to repeat. Full Rebuild only with the owner's word |
| A refresh failed after an earlier approval | Retry refresh. Never approve again to refresh a chart |
| A check looks out of date | Full recheck. Or delete the `ca_validation_checkpoints_v1` settings row with the application closed (owner authorization needed for the delete) |
| A mixed-history mapping must be undone | Remove it with the remove command; raw files were never changed |
| A disclosure row is stale | `adjusted_eod_last_sync_issues_v1` and `adjusted_eod_pending_refresh_v1` are rewritten by the next Sync or refresh |
| A phase must be removed | Revert that phase's commit; leftover settings rows are then simply unread |
| A reply was lost during an authorized approval | Do not approve again. Read the exact ids in the original database and check Approved history first |

No step in this document needs a database restore. If a restore is considered, stop and ask the owner.

## 16. First-time user walkthrough (CA-08C)

With a person who has not used the feature, using the application and its help only: complete a normal update, find missing coverage, tell a waiting event from a decision, inspect a grouped approval without approving, cancel, find a saved outcome, and explain what a blocked instrument means for a scan. Include a day with no changes. Record time, clicks, wrong interpretations and any outside help. Any need for SQL, a script, a developer or an AI assistant fails that scenario.

## 17. Evidence capture and report

For every step keep: the screenshot or copied text, the query CSV, and the hash list where relevant. Name files `<section>-<step>-<short name>`. The report lists, per section: result, evidence files, observed counts and times, and any deviation. End with the list of owner decisions that acceptance depends on (collected in the [progress table](2026-12-22_IST_CA_PROGRESS.md)) and the official evidence still missing.

## 18. What this acceptance cannot establish

- That any historical ownership, dividend, rights or demerger term is correct. Only official evidence can.
- That the 18 TIL dates are resolved, unless the official daily files are supplied.
- Production performance on other hardware.
- Behaviour of routes that are disabled by design (dividend routes, combined update shortcut).
