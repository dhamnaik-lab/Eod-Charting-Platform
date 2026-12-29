# Corporate Actions independent operation · progress and continuation · started 22 December 2026 IST

One table for the whole workstream. Update it with every phase. Statuses: Pending, Implementing, Implemented, Automated tests passed, CI passed, Merged, Windows acceptance pending, Fully accepted, Owner decision required.

| Phase | Scope | Branch | Pull request | Status | Report |
| --- | --- | --- | --- | --- | --- |
| CA-01 | Inventory, replay, decisions and receipts | merged | #277 | Merged · Fully accepted for receipts | [exit](2026-12-18_IST_CA_01_EXIT.md) |
| CA-02A | Event-date identity | merged | #309 | Merged · Native acceptance incomplete; identity rules V2 merged in #334, not yet tested in the app | [report](2026-12-21_IST_CA_02A.md) |
| CA-02B | Historical price-window resolution | merged | #311 | Merged · Native acceptance FAIL on 6.2; fix merged in #334, not yet tested in the app | [report](2026-12-22_IST_CA_02B.md) |
| CA-02C | Mixed price files and ownership | merged | #312 | Merged · 18 disputed TIL dates confirmed; mapping not authorized; official files missing | [report](2026-12-22_IST_CA_02C.md) |
| CA-03 | Resilient adjusted synchronization | merged | #313 | Merged · Native acceptance FAIL on 8.1, 8.2 and 8.4; fix merged in #334, not yet tested in the app | [report](2026-12-22_IST_CA_03.md) |
| CA-04 | Dividend verification framework | merged | #314 | Merged · Dividends stay deferred as designed · Owner decision required before any route is enabled | [report](2026-12-22_IST_CA_04.md) |
| CA-05 | Rights and demerger verification | merged | #315 | Merged · Holds work · Rights rules V2 on branch `claude/rights-self-service` ([record](2026-12-24_IST_RIGHTS_TERMS_V2.md)) · Owner decision still required for demergers | [report](2026-12-22_IST_CA_05.md) |
| CA-06 | Incremental validation and performance | merged | #316 | Merged · Reuse works: 11,322 of 11,322 reused, and a full recheck gave identical results · Step 11.4 not run | [report](2026-12-22_IST_CA_06.md) |
| CA-07 | Simplified workflow and recovery | merged | #317 | Merged · Native acceptance incomplete · Owner decision required on the combined shortcut | [report](2026-12-22_IST_CA_07.md) |
| CA-08 | Windows acceptance document for Codex | merged | #318 | Merged · First native run done: build `20261222.190258` not accepted ([result](2026-12-22_IST_CA_08_NATIVE_ACCEPTANCE_RESULT.md)) · Second run done: build `20261222.231552`, 1 failure, fixed and waiting for a rebuild ([result](2026-12-23_IST_CA_08_NATIVE_ACCEPTANCE_RESULT_RUN_2.md)) | [document](2026-12-22_IST_CA_08_WINDOWS_ACCEPTANCE.md) |

## How to continue in a fresh session

1. Read `AGENTS.md`, the [plan](../plans/2026-12-18_IST_CA_INDEPENDENT_OPERATION_PLAN.md), this file and the newest report in the table.
2. Every phase is merged. Fixes from the first native run are merged too: [Load & Validate speed](2026-12-22_IST_CA_LOAD_VALIDATE_SPEED_FIX.md) (#332) and [Sync, identity and waiting dates](2026-12-22_IST_CA_ACCEPTANCE_FIXES.md) (#334).
3. What remains is a second native run of the [consolidated document](2026-12-22_IST_CA_08_WINDOWS_ACCEPTANCE.md) on a portable built from `main @ f3d9fcda` or later, the owner decisions below, and the missing official evidence.
4. Pattern used so far: pure versioned rules in `crates/eod-plugin-india-ca/src/`, a query-only reader under `src-tauri-shell/src/database/corporate_action_imports/`, an additive optional field on the exact-ID read, Details text in `workspace/importDecision.tsx`, fixtures labelled `FIXTURE`.
5. GitHub checks run only for a pull request whose base is `main`.
6. Never merge without the owner's word. Never open the actual database. Keep A1, B1, explicit approval and raw-file immutability.

## Owner decisions still open

- Confirm whether a notice may be Ready while its event-date identity or price history is not proven (seen on BSE CHOICEIN and SOBME).
- CA-08: decided on 23 December 2026. The daily quotation update reports completion first and refreshes the adjusted store in the background ([change record](2026-12-23_IST_ADJUSTED_BACKGROUND_REFRESH.md)).
- CA-02A: show identity in Details through the list read; accept "official notice captured on or before its ex-date is dated proof". On 29 December 2026 the capture day became the [day in India](2026-12-29_IST_CA_CAPTURE_DAY_IN_INDIA.md); the owner left the face value of a rights notice on the UTC day for now.
- CA-02B: accept the 7-day window limit and the 20% terms band as reporting thresholds.
- CA-07: the combined update shortcut (kept off), whether the daily summary replaces the current completion message, and guided wording.
- CA-06: accept reuse of unchanged checks as the default for Load & Validate, with the 7-day limit and the Full recheck button.
- CA-05: the demerger decisions listed in the CA-05 report. The rights decisions were made on 24 December 2026 ([design](../plans/2026-12-23_IST_RIGHTS_SELF_SERVICE_DESIGN.md)).
- CA-04: on 25 December 2026 the owner lifted B1 for NSE dividends that pass the existing approval rules ([record](2026-12-25_IST_NSE_DIVIDENDS_READY.md)). The CA-04 routes stay disabled, and BSE dividends stay on hold. The other dividend decisions in the CA-04 report are open.
- CA-03: accept that leftover adjusted files are kept when the instrument list is empty or a run stops early.
- CA-02C: authorize saving a TIL mapping on the actual database once the 18 dates are reviewed; confirm quarantine stays an explicit choice.

## Missing official evidence

- Offer terms for pending rights notices (including CENTRLROAD import 32772) and cost-split evidence for open demergers.
- A dated official face-value history (needed for percentage dividends).
- Dated BSE code-to-symbol and ISIN history for dates other than master capture dates.
- Official suspension records.
- Daily quotation identity retained per trading date.
- Official BSE daily files for 16 April to 15 May 2026 (TIL), supplied locally by the owner.
