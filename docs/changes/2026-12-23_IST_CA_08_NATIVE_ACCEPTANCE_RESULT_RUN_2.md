# CA-08 native Windows acceptance: second run · build 20261222.231552 · 23 December 2026 IST

Second run of the [CA-08 plan](2026-12-22_IST_CA_08_WINDOWS_ACCEPTANCE.md) on the owner's PC and actual database, from 22 December 23:33 to 23 December 01:52 IST. The [first run](2026-12-22_IST_CA_08_NATIVE_ACCEPTANCE_RESULT.md) rejected build `20261222.190258`.

**Outcome: Adjusted Sync, the identity results and the waiting dates now work on the actual database. One step fails: a guided step gives a false answer.** Every protected record is unchanged. The owner decided to have it fixed before accepting ([change record](2026-12-23_IST_CA_PRICE_COVERAGE_ANSWER.md)).

| PASS | FAIL | INCOMPLETE | NOT RUN | Total |
| --- | --- | --- | --- | --- |
| 50 | 1 | 13 | 12 | 76 |

The counts include the 12 invariants in section 14. Seven of the NOT RUN rows are the engineering checks of section 4, which already ran for this code.

Evidence folder: `E:\TA Projects\EOD Charting Platform\tmp\fixtures\ca-08-native-20261222.231552\`. Paths in the tables are relative to it. Evidence marked COPY comes from a separate copy of the database.

## Environment

| Item | Value |
| --- | --- |
| Portable | `release\tauri-portable-win\EOD Chart Portable\EOD Chart.exe`, SHA-256 `F3F5D34AF62E0975F0D88A1923587774E5F5502C90E15079B6F91B7A83F28AEC` |
| Build | `20261222.231552`, built 23:15:52 IST |
| Commit | `f3d9fcda`, taken from the main folder's history: it was checked out at 23:15:42, before the build. Includes PRs 309, 311 to 318, 332 and 334 |
| Database | `E:\TA Projects\EOD Charting Platform\EOD DATABASE`, instance `bfe5ef402a3cc9dfc7aeaf384bd62541` |
| Windows | Windows 10 Pro 10.0.19045 |

## Failures

1. **Check price coverage contradicts the row it is pressed on (12.3).** For AVENIQUE (#46943) the title says "The latest bar before it is 10 December 2026". Check price coverage then answers "No quotation before the ex-date was found." The raw file `eod_data\BSE\AVENIQUE.eod` does end on 10 December 2026, so the second answer is false. The step in `GuidedExceptionPanel.tsx` reads only the verified quotations, which are empty while the identity is unverified, and ignores the nearest bars that PR 334 added. Any row with an unverified identity can show this. It changes no record.

## First-run failures, checked again

| First-run problem | This run |
| --- | --- |
| Status and Sync stopped for the whole database (8.1, 8.2, 8.4) | Fixed. 28,520 instruments written, only BSE TIL blocked |
| A waiting row did not name the date or the latest bar (6.2) | Fixed in the row. See Failures 1 for the step beside it |
| Ordinary BSE securities read as rivals | Fixed for DHARTI, 507912, AVENIQUE, ANTARIKSH, MARSONS, CASPIAN, 500940, FELDVR and EONELECT. BSE TIL still stops, as intended |

## Defects seen in steps that did not fail

1. **The daily quotation update now takes about 4.5 minutes longer.** After importing the prices it synchronizes the whole adjusted store before it finishes. That took 268 of 530 seconds, with the window at 80% and no message. It did not happen before, because no adjusted store existed.
2. **Status takes 60 to 110 seconds** with no progress shown.
3. **The status calls the store incomplete when it is complete.** The 68 "missing" instruments are 67 with no quotations and BSE TIL.
4. **Closing or killing the application during a Sync leaves one temporary file** (`.tmp`) in the adjusted folder (COPY). The next Sync removed it.
5. **Still open from the first run:** the same candidate repeated many times in Details; rights terms misread for ALOKTEXT #16223 and CENTRLROAD #32772; no Retry verification on Ready or approved notices, and no identity or price-window result on a Ready notice after a load that reuses its check.
6. **QUADRANT #46974** names itself "waiting for a check" before Retry verification and "not verified" after it. Before a retry, rows loaded from a saved check show the more general wording.

## Results by step

| Step | Result | Observed | Evidence |
| --- | --- | --- | --- |
| 1.1 | PASS | Executable, hash, build number and time recorded | `01-1-environment.json` |
| 1.2 | PASS | Path, hashes and instance id recorded; the window shows the same path | `01-2-sqlite-hashes-before.csv`, `screens\01-2-active-database-1.jpg` |
| 1.3 | PASS | Commit taken from the main folder's history, not embedded in the executable | `01-1-environment.json` |
| 1.4 | PASS | 39.7 GB free on E:; the adjusted folder existed and was empty | `01-1-environment.json` |
| 1.5 | PASS | Evidence folder kept | `01-1-environment.json` |
| 2 | PASS | Q1 to Q9 before and after | `before\*.csv`, `after\*.csv` |
| 3.1 | PASS | 34,128 raw files, 1,886,914,432 bytes, identical to the end of the first run | `03-1-raw-before.csv` |
| 3.2 | PASS | Zero differences from the first baseline to just before the daily update, and from the second baseline to the end. The update itself only appended: 8,922 files gained one record, 5 files are new, no earlier record changed | `11-4-raw-just-before-update.csv`, `11-4-raw-append-only.txt`, `11-4-raw-after-update-new-baseline.csv`, `03-2-raw-after.csv` |
| 3.3 | PASS | Empty before. 28,520 files after the first Sync; after the daily update 8,513 changed and 5 new, which the automatic refresh in the update wrote | `03-3-adjusted-before.csv`, `08-3-adjusted-after-sync-1.csv`, `11-4-adjusted-after-update.csv` |
| 4.1 | NOT RUN | Not repeated, the code has not changed. The [change note](2026-12-22_IST_CA_ACCEPTANCE_FIXES.md) records Rustfmt PASS on the changed files |  |
| 4.2 | NOT RUN | Not repeated, the code has not changed. The [change note](2026-12-22_IST_CA_ACCEPTANCE_FIXES.md) records 632 and 24 passed for Corporate Actions and the adjusted store; whole backend library 1,907 passed and 7 failed outside this work |  |
| 4.3 | NOT RUN | Not repeated, the code has not changed. The [change note](2026-12-22_IST_CA_ACCEPTANCE_FIXES.md) records 149 passed for the India plugin crate |  |
| 4.4 | NOT RUN | Not repeated, the code has not changed. The [change note](2026-12-22_IST_CA_ACCEPTANCE_FIXES.md) records 622 and 458 passed, typecheck clean |  |
| 4.5 | NOT RUN | Not repeated, the code has not changed. The [change note](2026-12-22_IST_CA_ACCEPTANCE_FIXES.md) records no result for the two validation profiles; both passed on the first run's code |  |
| 4.6 | NOT RUN | Not repeated, the code has not changed. The [change note](2026-12-22_IST_CA_ACCEPTANCE_FIXES.md) records the counts above |  |
| 4.7 | NOT RUN | Not repeated, the code has not changed. The [change note](2026-12-22_IST_CA_ACCEPTANCE_FIXES.md) records nothing for this item |  |
| 5.1 | INCOMPLETE | 14,900 actions: Ready 2, Waiting 54, Review 1, Deferred 14,843, as in the first run. Approval previews not opened, because Approve Ready must not be pressed | `screens\05-1-load-complete-14m37s-*.jpg`, `screens\05-1-pending-by-type-1.jpg` |
| 5.2 | INCOMPLETE | Recorded for all seven rows. DHARTI, 507912 and FELDVR: identity unresolved for lack of dated evidence, no longer rival securities. BSE TIL: more than one security. BSE CHOICEIN and SOBME: identity verified. No Retry verification on approved NSE CHOICEIN or on the two Ready rows; the Ready rows were read from the load itself | `screens\05-2-*.jpg` |
| 5.3 | INCOMPLETE | Every status and fingerprint of the six rows that show an identity result is identical after the restart. Approved NSE CHOICEIN shows no result to compare | `13-2-before-after-restart.txt` |
| 5.4 | PASS | Nothing was acted on | `after\*.csv` |
| 6.1 | INCOMPLETE | Status recorded for every row, and the route fingerprint for every row except 507912. Quotations are shown where the identity is verified (BSE CHOICEIN, SOBME); elsewhere the screen says no price history is read | `screens\05-2-*.jpg`, `screens\06-1-*.jpg` |
| 6.2 | PASS | AVENIQUE: "needs a quotation on or after 11 December 2026. The latest bar before it is 10 December 2026." 507912 and ANTARIKSH name both sides | `screens\06-1-AVENIQUE-46943-*.jpg`, `screens\05-2-507912-45977-*.jpg` |
| 6.3 | INCOMPLETE | Every status and every fingerprint compared is identical after the restart. The route fingerprints of BSE TIL and 507912 were not recorded before it | `13-2-before-after-restart.txt` |
| 7.1 | PASS | 18 dates from 16 April to 15 May 2026, each "disputed · no official quotation" | `screens\07-1-TIL-disputed-dates-*.jpg` |
| 7.2 | NOT RUN | Official BSE daily files not supplied |  |
| 7.3 | PASS | TIL chart stops with the conflict message. A scan of TIL on the COPY gives the same message and no result | `screens\07-3-TIL-chart-conflict-*.jpg`, `screens\COPY-08-5-scan-blocked-TIL-1.jpg` |
| 7.4 | NOT RUN | Not authorized |  |
| 8.1 | PASS | 28,588 instruments, 0 synced, 28,588 missing, 0 orphans. The status took 60 to 90 seconds with no progress shown | `screens\08-1-status-*.jpg` |
| 8.2 | PASS | 8 min 57 s: 28,588 total, 0 fresh, 28,520 newly written, 67 empty, 1 blocked, 0 stale, 1 missing, 0 failed; did not stop early | `screens\08-2-sync-1-result-1.jpg` |
| 8.3 | PASS | 77 s: 28,520 fresh, 0 newly written. All 28,520 adjusted files identical | `screens\08-3-sync-2-result-1.jpg`, `08-3-adjusted-after-sync-1.csv`, `08-3-adjusted-after-sync-2.csv` |
| 8.4 | PASS | BSE TIL is named with its reason; all other instruments were synchronized | `screens\08-2-sync-1-result-1.jpg` |
| 8.5 | PASS | TIL shows its error; NSE CHOICEIN charts correctly in adjusted mode. A scan run while NSE files were still missing named the first missing file (NSE:CPPLUS), switched to the TypeScript backend and finished | `screens\07-3-*.jpg`, `screens\08-5-*.jpg` |
| 8.6 | PASS | Closed 25 seconds into a Sync that had nothing to write; after reopening, 28,525 fresh and 0 written. COPY: closed after 2,133 of 9,000 stale instruments were rewritten; the next Sync kept 21,653 and wrote the other 6,867 | `screens\08-6-*.jpg`, `COPY-08-6-setup.txt`, `screens\COPY-08-6-after-normal-close-1.jpg` |
| 8.7 | PASS | Zero raw differences after each Sync | `08-7-raw-after-sync-1.csv`, `08-7-raw-after-sync-2.csv` |
| 8.8 | PASS | COPY. Killed at 5,018 files: status showed 5,018 synced and 23,570 missing; the next Sync kept those 5,018, wrote 23,502 and left no temporary file. Raw files on the copy unchanged | `COPY-08-8-*.txt`, `screens\COPY-08-8-*.jpg`, `COPY-raw-after-kill-and-sync.csv` |
| 8.9 | NOT RUN | Needs a small test disk, and creating one needs administrator rights |  |
| 8.10 | PASS | COPY. INFY read as 1 stale, and the next Sync wrote 1 and kept 28,519 | `COPY-08-10-delete-row.txt`, `screens\COPY-08-10-*.jpg` |
| 8.11 | INCOMPLETE | Nothing was waiting for a retry on the actual database. COPY: with one simulated failed refresh, Retry refresh wrote 1 file and cleared the entry; Q3, Q4 and Q5 unchanged | `COPY-08-11-compare.txt`, `screens\COPY-08-11-retry-refresh-*.jpg` |
| 9.1 | INCOMPLETE | Nine pending notices re-checked. No pending "including" notice exists, and approved notices have no Retry | `screens\09-1-*.jpg` |
| 9.2 | PASS | Every route reads "not enabled"; the same-day pair name each other (45156, 45157) | `screens\09-1-*.jpg` |
| 9.3 | PASS | None became Ready; B1 wording shown; Q3, Q4, Q5 and Q8 unchanged | `cp2-after-sections-5-7-9-10\*.csv` |
| 9.4 | PASS | Evidence needed 8; Not handled by the simple cash route 1 | `screens\09-1-*.jpg` |
| 10.1 | PASS | On hold; premium-only is a secondary reason after "mixes the rights issue with another component". No calculation, and 30 is not shown as the issue price. The premium itself reads "Not stated" (known defect) | `screens\10-1-CENTRLROAD-32772-*.jpg` |
| 10.2 | INCOMPLETE | No pending equity rights notice states a price the application recognizes. ALOKTEXT "@ Par Rs 10" still reads "does not state the issue price" (known defect), so there was no calculation to check | `screens\10-2-ALOKTEXT-16223-*.jpg` |
| 10.3 | PASS | BHAGYANGR keeps 11.655128; AHLEAST has no saved and no proposed value | `screens\10-3-*.jpg` |
| 10.4 | NOT RUN | No terms file supplied |  |
| 11.1 | PASS | 12 min 15 s; 0 reused, all 11,322 checked again | `screens\11-1-full-recheck-done-12m15s-*.jpg`, `11-1-full-recheck-watch.txt` |
| 11.2 | PASS | 3 min 41 s; 11,322 reused, 0 checked again | `screens\11-2-unchanged-load-3m41s-*.jpg` |
| 11.3 | INCOMPLETE | The application offers no export of the Pending table. Instead, all 11,322 saved results of the first load and the full recheck were compared: 0 different. Table counts and the Ready set match | `11-3-first-load-vs-full-recheck.txt` |
| 11.4 | PASS | 4 min 0 s; 10 checked again, 11,312 reused. All 10 have ex-dates from 9 to 18 December and a new bar on 22 December | `11-4-rechecked-notices.txt`, `screens\11-4-load-after-update-4m00s-*.jpg` |
| 11.5 | PASS | 13 min 37 s. All 11,322 results compared with the incremental table: 0 different. Table counts and the Ready set match | `11-5-incremental-vs-full.txt`, `screens\11-5-full-recheck-after-update-13m37s-1.jpg` |
| 11.6 | PASS | Full recheck 12 min 15 s, unchanged load 3 min 41 s: about 3.3 times faster | `11-1-full-recheck-watch.txt`, `screens\11-2-unchanged-load-3m41s-1.jpg` |
| 11.7 | PASS | Q3, Q4 and Q5 unchanged; checkpoint row present | `after\*.csv` |
| 12.1 | PASS | Three actions present, Full recheck beside Load & Validate. The first button reads "Fetch Data" | `screens\05-1-load-complete-14m37s-2.jpg` |
| 12.2 | INCOMPLETE | Seen: missing quotation, two histories, identity, rights terms, dividend hold, other hold. Demergers are still hidden behind unverified identity, and approved records show no guided panel | `screens\12-2-*.jpg`, `screens\06-1-AVENIQUE-46943-*.jpg` |
| 12.3 | FAIL | See Failures 1. The other steps offered (View disputed dates, Retry verification, View official evidence) gave correct text, and none changed a record. Open history was not offered | `screens\12-3-*.jpg`, `screens\07-1-TIL-disputed-dates-*.jpg` |
| 12.4 | PASS | Ctrl+F, arrow and End keys, Tab order, date controls, exchange and type filters work. Maintenance opens and was not used | `screens\12-4-*.jpg` |
| 12.5 | INCOMPLETE | After cancel: "Operation stopped on request", "Pending queue not validated", Ready 0. The Approve menu was not opened | `screens\12-5-cancelled-*.jpg` |
| 13.1 | PASS | Same path and instance id | `screens\13-1-reopened-1.jpg`, `after\02-Q1-instance-id.csv` |
| 13.2 | INCOMPLETE | 20 notices, 80 pairs of screenshots: identical except the number of the saved check. 500940 #45156 and CAMLINFINE were not repeated | `13-2-before-after-restart.txt`, `screens-restart\*.jpg` |
| 13.3 | PASS | 3 min 42 s; 11,322 reused, 0 checked again | `screens\13-3-load-after-restart-3m42s-*.jpg` |
| 13.4 | PASS | 28,520 synced, 0 stale, as left. The next Sync wrote 0 files | `screens\13-4-sync-after-restart-*.jpg`, `11-4-adjusted-just-before-update.csv` |
| 13.5 | PASS | Queue not validated and Ready 0 after reopening | `screens\13-1-reopened-1.jpg` |
| 16 | NOT RUN | Needs a first-time user |  |

## Invariants (section 14)

| Invariant | Result | Check | Evidence |
| --- | --- | --- | --- |
| Raw `.eod` files unchanged by Corporate Actions steps | PASS | Zero differences in both periods; see 3.2 | `11-4-raw-just-before-update.csv`, `03-2-raw-after.csv` |
| Ledger unchanged | PASS | Q3 identical, 16,441 rows | `14-before-after-compare.txt` |
| Approval links, status and receipts unchanged | PASS | Q4 and Q5 identical | `14-before-after-compare.txt` |
| Historical attribution preserved | PASS | Q5 identical, 23,224 decisions | `14-before-after-compare.txt` |
| Database instance | PASS | Q1 identical | `after\02-Q1-instance-id.csv` |
| No automatic approval | PASS | Q8 identical, no new ledger row. `corporate_actions.auto_approval.split_bonus.enabled` was already `true` and cannot act in this build | `after\02-Q8-policy.csv` |
| B1 dividend deferral | PASS | Step 9.3 | `cp2-after-sections-5-7-9-10\*.csv` |
| A1 shared ISIN and settlement | PASS | Identity and ISIN history identical; TIL and TILPP rows keep their identity. The daily update added 5 instruments and changed the series of 12 | `14-identity-and-settings.txt` |
| No saved factor rewritten | PASS | Q3 identical | `14-before-after-compare.txt` |
| Intraday unaffected | INCOMPLETE | The database has no intraday data to chart | `screens\14-no-intraday-data-1.jpg` |
| Bhavcopy recovery and durability | PASS | One daily update: 8,927 rows for 22 December, 0 failed, and all 8,922 deferred files verified and published. It ended "Completed With Unresolved Coverage" | `11-4-bhavcopy-runtime-log.txt`, `screens\11-4-daily-update-*.jpg` |
| Only expected settings rows written | PASS | Q7 shows the checkpoint row and the last Sync's issues. The application also saved its own chart layout | `14-identity-and-settings.txt` |

Expected growth only: `scan_runs`, `corporate_action_scan_results` and `adjusted_eod_sync_state`, and from the daily update `instruments` (+5), `bhavcopy_coverage_v1`, `bhavcopy_download_attempts` and `download_log`.

## Times on this PC

| Operation | Time |
| --- | --- |
| First Load & Validate (everything checked once) | 14 min 37 s |
| Full recheck, before and after the update | 12 min 15 s and 13 min 37 s |
| Load & Validate, nothing changed; same after a restart | 3 min 41 s; 3 min 42 s |
| Load & Validate after the daily update (10 checked again) | 4 min 0 s |
| First Sync; a Sync with nothing to write | 8 min 57 s; 70 to 77 s |
| Daily update, of which adjusted store | 8 min 50 s; 4 min 28 s |

Other programs were running, and free memory was between 1 and 2 GB of 12 GB.

## Deviations from the plan

- The assistant operated the application window, as the owner asked. The owner authorized one daily quotation update for step 11.4.
- **Two raw baselines.** The raw files were identical from the first baseline to just before the update. The update appended one record to 8,922 files and added 5 files; no earlier record changed. The second baseline was taken straight after it.
- Restart comparison used 80 pairs of screenshots of 20 notices. 54 are identical; the other 26 differ only in the number of the saved check, because a full recheck ran in between.
- The COPY ran in the same portable with its own profile folder, so the owner's application settings and recent databases were not used.
- The scan in 8.5 used the owner's saved scanner setup and added entries to the owner's alert history. A chart tab was opened for the chart checks and closed again.

## Owner decisions and missing evidence

- Whether the daily update should synchronize the whole adjusted store before it reports completion.
- Whether a notice may be Ready while its price history is "not proven for these dates" (BSE CHOICEIN, SOBME).
- Other open decisions and missing official evidence are in the [progress table](2026-12-22_IST_CA_PROGRESS.md), including the BSE daily files for 16 April to 15 May 2026 (TIL).

## What this run cannot establish

- That any historical ownership, dividend, rights or demerger term is correct. Only official evidence can.
- That the 18 TIL dates are resolved.
- Performance on other hardware.
- Behaviour of routes that are disabled by design.
- Approval itself: Approve Ready was never pressed or opened.
