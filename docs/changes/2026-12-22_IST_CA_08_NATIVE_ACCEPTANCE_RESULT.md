# CA-08 native Windows acceptance: result · build 20261222.190258 · 22 December 2026 IST

Result of running the [CA-08 plan](2026-12-22_IST_CA_08_WINDOWS_ACCEPTANCE.md) on the owner's PC and actual database.

**Outcome: not accepted.** Adjusted Sync does not work on the actual database, so most of section 8 could not be tested. Every protected record is unchanged.

| PASS | FAIL | INCOMPLETE | NOT RUN | Total |
| --- | --- | --- | --- | --- |
| 41 | 4 | 16 | 15 | 76 |

The counts include the 12 invariants in section 14.

Evidence folder: `E:\TA Projects\EOD Charting Platform\tmp\fixtures\ca-08-native-20261222.190258\` (called `EV` below). The earlier run on the slow build is in `...\ca-08-native-20261222.163550\` (called `EV0`).

## Environment

| Item | Value |
| --- | --- |
| Portable | `release\tauri-portable-win\EOD Chart Portable\EOD Chart.exe`, SHA-256 `25670CF2A38630ADA41D58F69BE0243BEE1B18B969E171D76A09E1413278237B` |
| Build | `20261222.190258`, built 19:02:58 IST |
| Commit | `e99f24a9`, taken from the main folder's history: it was checked out at 19:00:34, before the build. Includes PRs 309, 311 to 318 and 332 |
| Database | `E:\TA Projects\EOD Charting Platform\EOD DATABASE`, instance `bfe5ef402a3cc9dfc7aeaf384bd62541` |
| Windows | Windows 10 Pro 10.0.19045 |

## Failures

1. **Adjusted status and Sync stop for the whole database (8.1, 8.2, 8.4).** Both return `Conflicting BSE security-code ISIN for 505196; review identity before charting.` No instrument was synchronized. `load_canonical_active_contexts` in `src-tauri-shell/src/database/adjusted_eod.rs` returns the first identity error while it builds the instrument list, before the loop that is meant to report a blocked instrument and continue. The failed Sync left an empty `eod_adjusted` folder in the database folder.
2. **A waiting row does not name the date needed or the latest bar (6.2).** AVENIQUE (#46943) is "Waiting for EOD Data", and its Details say only "Check the previous and ex-date prices in Bhavcopy". After Retry verification it says two price histories appear.

## Defects seen in steps that did not fail

1. **Ordinary BSE securities read as "More than one security could own this event".** Seen on DHARTI, 507912, AVENIQUE, ANTARIKSH, MARSONS, CASPIAN and 500940. The database holds 4,243 BSE codes both as a numeric symbol and as the code of a named symbol, and the rules count the two as rival symbols. 1,918 pending BSE notices have this pattern. Details then says "Two price histories appear" and offers View disputed dates. Renamed NSE securities (FELDVR, EONELECT) read the same way.
2. **The same candidate is listed many times** in Details, once per dated record, with no date to tell the lines apart.
3. **Rights terms misread.** ALOKTEXT #16223 "2:3@ Par Rs 10 Per Share" shows no stated issue price. CENTRLROAD #32772 "At Rs 30 Premium" shows the premium as "Not stated". Both stay on hold.
4. **BAGMANE #43598** says its default price history belongs to another security, although the only history examined is BAGMANE.
5. **BSE CHOICEIN and SOBME are Ready while their event-date identity is unverified.** Details reports the two separately. The owner should confirm that this is intended.
6. **No Retry verification** on Ready or approved notices. After a Load & Validate that reuses checks, a Ready notice shows no identity or price-window result at all.
7. **Full checks are still slower than on 18 December.** The price-check stage took about 9.5 minutes against about 4 minutes then.

## Results by step

| Step | Result | Observed | Evidence |
| --- | --- | --- | --- |
| 1.1 | PASS | Executable, hash, build number and time recorded | `EV\01-1-environment.json` |
| 1.2 | PASS | Path, hashes and instance id recorded; the window shows the same path | `EV\01-2-sqlite-hashes-before.csv`, `screens\01-2-active-database.jpg` |
| 1.3 | PASS | Commit taken from the main folder's history, not embedded in the executable | `EV\01-1-environment.json` |
| 1.4 | PASS | 4.9 GB free on E: at the baseline; no adjusted store | `EV\01-1-environment.json` |
| 1.5 | PASS | Evidence folder kept | `EV` |
| 2 | PASS | Q1 to Q9 before and after | `EV\before\`, `EV\after\` |
| 3.1 | PASS | 34,128 raw files, 1,886,914,432 bytes | `EV\03-1-raw-before.csv` |
| 3.2 | PASS | Zero differences | `EV\03-2-raw-after.csv` |
| 3.3 | INCOMPLETE | Lists taken, but both are empty because Sync never wrote a file | `EV\03-3-adjusted-before.csv`, `EV\03-3-adjusted-after.csv` |
| 4.1 | PASS | 30 files, and the PR 332 file | `EV0\04-1-rustfmt.txt` |
| 4.2 | PASS | 630, 23, 3 and 1 passed; 20 ignored. First group again with the fix: 632 passed | `EV0\04-2-*.txt`, `EV0\fix-tests-corporate-action-imports.txt` |
| 4.3 | PASS | 13, 7, 5, 13, 12 and 3; whole crate 145 | `EV0\04-3-*.txt` |
| 4.4 | PASS | 621 and 458 tests; typecheck clean | `EV0\04-4-*.txt` |
| 4.5 | PASS | Both profiles | `EV0\04-5-*.txt` |
| 4.6 | PASS | Counts recorded as observed | this table |
| 4.7 | NOT RUN | The plan's filters do not include `i4_historical_reporting_*` | |
| 5.1 | INCOMPLETE | 14,900 actions: Ready 2, Waiting 54, Review 1, Deferred 14,843. Approval previews not opened, because Approve Ready must not be pressed | `screens\05-1-*.jpg` |
| 5.2 | INCOMPLETE | DHARTI, 507912, BSE TIL and FELDVR recorded. No Retry verification for NSE CHOICEIN (approved), BSE CHOICEIN or SOBME (Ready); the last two were read after a full check | `screens\05-2-*.jpg` |
| 5.3 | INCOMPLETE | All rows that offer Retry are identical after restart; the other three could not be repeated | `EV\13-2-before-after-restart.csv` |
| 5.4 | PASS | Nothing was acted on | `EV\after\` |
| 6.1 | INCOMPLETE | Recorded for all rows except the FELDVR route fingerprint. No quotations are shown while identity is unverified | `screens\05-2-*.jpg`, `screens\06-1-*.jpg` |
| 6.2 | FAIL | See Failures 2 | `screens\06-1-AVENIQUE-46943-*.jpg` |
| 6.3 | PASS | Recorded statuses and fingerprints identical after restart | `EV\13-2-before-after-restart.csv` |
| 7.1 | PASS | 18 dates from 16 April to 15 May 2026, each "disputed · no official quotation" | `screens\07-1-*.jpg` |
| 7.2 | NOT RUN | Official BSE daily files not supplied | |
| 7.3 | INCOMPLETE | TIL chart stops with the conflict message. No scan was run | `screens\07-3-*.jpg` |
| 7.4 | NOT RUN | Not authorized | |
| 8.1 | FAIL | See Failures 1 | `screens\08-1-*.jpg` |
| 8.2 | FAIL | See Failures 1 | `screens\08-2-*.jpg` |
| 8.3 | NOT RUN | Blocked by 8.2 | |
| 8.4 | FAIL | TIL's reason is shown, but no other instrument was synchronized | `screens\08-2-*.jpg` |
| 8.5 | INCOMPLETE | TIL shows its error; NSE CHOICEIN charts correctly in adjusted mode. No scan was run | `screens\07-3-*.jpg`, `screens\14-healthy-chart-*.jpg` |
| 8.6 | NOT RUN | Blocked by 8.2 | |
| 8.7 | PASS | Zero raw differences | `EV\03-2-raw-after.csv` |
| 8.8 | NOT RUN | A copy would have the same conflict | |
| 8.9 | NOT RUN | A copy would have the same conflict | |
| 8.10 | NOT RUN | A copy would have the same conflict | |
| 8.11 | NOT RUN | Status could not load, so no retry was offered | |
| 9.1 | INCOMPLETE | Nine pending notices re-checked. No pending "including" notice was found, and approved notices have no Retry | `screens\09-1-*.jpg` |
| 9.2 | PASS | Every route reads "not enabled"; the same-day pair name each other (45156, 45157) | `screens\09-1-*.jpg` |
| 9.3 | PASS | None became Ready; B1 wording shown; Q3, Q4, Q5 and Q8 unchanged | `EV\cp5-after-sections-9-10\` |
| 9.4 | PASS | Evidence needed 8; Not handled by the simple cash route 1 | `screens\09-1-*.jpg` |
| 10.1 | PASS | On hold; premium-only is a secondary reason after "mixes the rights issue with another component". No calculation, and 30 is not shown as the issue price. See defect 3 | `screens\10-1-*.jpg` |
| 10.2 | INCOMPLETE | The one notice tried with a stated price (ALOKTEXT) is not recognized, so there was no calculation to check | `screens\10-2-*.jpg` |
| 10.3 | PASS | BHAGYANGR keeps 11.655128; AHLEAST has no saved and no proposed value | `screens\10-3-*.jpg` |
| 10.4 | NOT RUN | No terms file supplied | |
| 11.1 | PASS | 13 min 3 s; all 11,322 checked again | `screens\11-1-*.jpg`, `EV\11-1-full-recheck-scan-runs.txt` |
| 11.2 | PASS | 3 min 40 s; 11,322 reused, 0 checked again | `screens\11-2-*.jpg` |
| 11.3 | INCOMPLETE | The table was not exported. Instead, all 11,322 saved results of the first run and the full recheck were compared: 0 different. Table counts and the Ready set match | `EV\11-3-first-run-vs-full-recheck.txt` |
| 11.4 | NOT RUN | The daily quotation update was not authorized | |
| 11.5 | NOT RUN | Needs 11.4 | |
| 11.6 | PASS | First run 14 min 38 s, full recheck 13 min 3 s, unchanged 3 min 40 s, unchanged after restart 4 min 6 s | rows 11.1, 11.2 and 13.3 |
| 11.7 | PASS | Q3, Q4 and Q5 unchanged; checkpoint row present | `EV\after\` |
| 12.1 | PASS | Three actions present, Full recheck beside Load & Validate. The first button reads "Fetch Data" | `screens\05-1-load-complete-14m38s.jpg` |
| 12.2 | INCOMPLETE | Seen: two histories, identity, rights terms, dividend hold, other hold. Not reached: missing quotation, saved adjustment, demerger (hidden behind identity) | `screens\12-2-*.jpg` |
| 12.3 | INCOMPLETE | View disputed dates, Retry verification, View official evidence and Check price coverage work and changed nothing. Retry refresh and Open history were not offered | `screens\12-3-*.jpg`, `screens\07-1-*.jpg` |
| 12.4 | INCOMPLETE | Ctrl+F and the exchange and type filters work. Date controls and full keyboard use not tested; Maintenance only opened | `screens\12-4-*.jpg` |
| 12.5 | INCOMPLETE | After cancel: "Pending queue not validated", Ready 0, Unchecked 57. The Approve menu was not opened | `screens\12-5-*.jpg` |
| 13.1 | PASS | Same path and instance id | `EV\after\02-Q1-instance-id.csv` |
| 13.2 | INCOMPLETE | 19 notices, 44 pairs of screenshots, all byte-identical. CHOICEIN, SOBME and CAMLINFINE not repeated | `EV\13-2-before-after-restart.csv` |
| 13.3 | PASS | No new scan run after the restart | `EV\after\02-Q2-row-counts.csv` |
| 13.4 | NOT RUN | Blocked by 8.2 | |
| 13.5 | PASS | Queue not validated and Ready 0 after reopening | this run's window, 20:17 |
| 16 | NOT RUN | Needs a first-time user | |

## Invariants (section 14)

| Invariant | Result | Check |
| --- | --- | --- |
| Raw `.eod` files unchanged | PASS | 34,128 files, zero differences |
| Ledger unchanged | PASS | Q3 identical, 16,441 rows |
| Approval links, status and receipts unchanged | PASS | Q4 and Q5 identical |
| Historical attribution preserved | PASS | Q5 identical, 23,224 decisions |
| Database instance | PASS | Q1 identical |
| No automatic approval | PASS | Q8 identical, no new ledger row. `corporate_actions.auto_approval.split_bonus.enabled` was already `true`; the backend command it needs is not registered in this build |
| B1 dividend deferral | PASS | Step 9.3 |
| A1 shared ISIN and settlement | PASS | `instruments`, identity history and ISIN history tables identical |
| No saved factor rewritten | PASS | Q3 identical |
| Intraday unaffected | INCOMPLETE | The database has no intraday tables to chart |
| Bhavcopy recovery and durability | NOT RUN | The daily update was not authorized |
| Only expected settings rows written | PASS | Only `ca_validation_checkpoints_v1` was added |

Only `scan_runs` (+46) and `corporate_action_scan_results` (+22,644) also grew, as Load & Validate and Full recheck are designed to do.

## Deviations from the plan

- The owner asked the assistant to operate the application window instead of guiding the owner through it.
- The first build, `20261222.163550`, was too slow to finish Load & Validate: about 11 minutes for the first 500 checks. The owner approved a [fix](2026-12-22_IST_CA_LOAD_VALIDATE_SPEED_FIX.md), merged it as PR 332 and rebuilt. Sections 5 onward ran on the new build with a new baseline.
- Section 4 ran on commit `0bfeb5b6`. After the fix, only the first group of 4.2 and Rustfmt were repeated locally; GitHub checks passed on PR 332.
- Baseline queries ran on a hash-verified copy of the database. Later checks used a read-only connection to the actual file.
- The Maintenance page was opened once by mistake. Nothing was entered or saved there.

## Owner decisions and missing evidence

- Decisions still open are listed in the [progress table](2026-12-22_IST_CA_PROGRESS.md). This run adds: whether a notice may be Ready while its event-date identity is unverified, and whether to authorize the daily update for 11.4.
- Official evidence still missing is listed there too, including the BSE daily files for 16 April to 15 May 2026 (TIL).

## What this run cannot establish

- That any historical ownership, dividend, rights or demerger term is correct. Only official evidence can.
- That the 18 TIL dates are resolved.
- Performance on other hardware.
- Behaviour of routes that are disabled by design.
- Anything about Adjusted Sync beyond the failure: repeat runs, interruption, low disk space and retry are untested.
