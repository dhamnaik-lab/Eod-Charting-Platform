# Corporate Actions independent operation · progress and continuation · started 22 December 2026 IST

One table for the whole workstream. Update it with every phase. Statuses: Pending, Implementing, Implemented, Automated tests passed, CI passed, Merged, Windows acceptance pending, Fully accepted, Owner decision required.

| Phase | Scope | Branch | Pull request | Status | Report |
| --- | --- | --- | --- | --- | --- |
| CA-01 | Inventory, replay, decisions and receipts | merged | #277 | Merged · Fully accepted for receipts | [exit](2026-12-18_IST_CA_01_EXIT.md) |
| CA-02A | Event-date identity | merged | #309 | Merged · Windows acceptance pending | [report](2026-12-21_IST_CA_02A.md) |
| CA-02B | Historical price-window resolution | `claude/ca-02b-price-window` | #311 (draft, base `main`) | CI passed · Windows acceptance pending | [report](2026-12-22_IST_CA_02B.md) |
| CA-02C | Mixed price files and ownership | `claude/ca-02c-mixed-history` (stacked on CA-02B) | #312 (draft) | Automated tests passed · Windows acceptance pending | [report](2026-12-22_IST_CA_02C.md) |
| CA-03 | Resilient adjusted synchronization | `claude/ca-03-resilient-sync` (stacked on CA-02C) | #313 (draft) | Automated tests passed · Windows acceptance pending | [report](2026-12-22_IST_CA_03.md) |
| CA-04 | Dividend verification framework | `claude/ca-04-dividend-verification` (stacked on CA-03) | #314 (draft) | Automated tests passed · Owner decision required before any route is enabled · Windows acceptance pending | [report](2026-12-22_IST_CA_04.md) |
| CA-05 | Rights and demerger verification | `claude/ca-05-rights-demerger` (stacked on CA-04) | #315 (draft) | Automated tests passed · Owner decision required on acceptable evidence · Windows acceptance pending | [report](2026-12-22_IST_CA_05.md) |
| CA-06 | Incremental validation and performance | `claude/ca-06-incremental-validation` (stacked on CA-05) | #316 (draft) | Automated tests passed · Windows acceptance pending | [report](2026-12-22_IST_CA_06.md) |
| CA-07 | Simplified workflow and recovery | `claude/ca-07-simplified-workflow` (stacked on CA-06) | #317 (draft) | Automated tests passed · Owner decision required on the combined shortcut · Windows acceptance pending | [report](2026-12-22_IST_CA_07.md) |
| CA-08 | Windows acceptance document for Codex | `claude/ca-08-windows-acceptance` (stacked on CA-07, documents only) | draft, number in the pull request list | Document written · Windows acceptance pending (nothing in it has been run) | [document](2026-12-22_IST_CA_08_WINDOWS_ACCEPTANCE.md) |

## How to continue in a fresh session

1. Read `AGENTS.md`, the [plan](../plans/2026-12-18_IST_CA_INDEPENDENT_OPERATION_PLAN.md), this file and the newest report in the table.
2. Check open pull requests on GitHub. Each phase has its own branch and draft pull request. A later phase is stacked on the earlier branch until that one is merged; then merge `main` into the later branch.
3. Every phase from CA-02B to CA-08 now has a branch and a draft pull request. What remains is owner review, merging in order (each later branch takes `main` after the earlier one merges), the owner decisions below, and Windows acceptance by Codex from the [consolidated document](2026-12-22_IST_CA_08_WINDOWS_ACCEPTANCE.md).
4. Pattern used so far: pure versioned rules in `crates/eod-plugin-india-ca/src/`, a query-only reader under `src-tauri-shell/src/database/corporate_action_imports/`, an additive optional field on the exact-ID read, Details text in `workspace/importDecision.tsx`, fixtures labelled `FIXTURE`.
5. GitHub checks run only for a pull request whose base is `main`. A stacked pull request gets its checks after the earlier one is merged and `main` is merged into it. One intermittent failure was seen on #311 in `nse_identity_imports` tests `i4_historical_reporting_*`, which this workstream does not touch; a re-run passed.
6. Never merge without the owner's word. Never open the actual database. Keep A1, B1, explicit approval and raw-file immutability.

## Owner decisions still open

- CA-02A: show identity in Details through the list read; accept "official notice captured on or before its ex-date is dated proof".
- CA-02B: accept the 7-day window limit and the 20% terms band as reporting thresholds.
- CA-07: the combined update shortcut (kept off), whether the daily summary replaces the current completion message, and guided wording.
- CA-06: accept reuse of unchanged checks as the default for Load & Validate, with the 7-day limit and the Full recheck button.
- CA-05: the five rights and demerger decisions listed in the CA-05 report.
- CA-04: the five dividend decisions listed in the CA-04 report. B1 deferral stays until then.
- CA-03: accept that leftover adjusted files are kept when the instrument list is empty or a run stops early.
- CA-02C: authorize saving a TIL mapping on the actual database once the 18 dates are reviewed; confirm quarantine stays an explicit choice.

## Missing official evidence

- Offer terms for pending rights notices (including CENTRLROAD import 32772) and cost-split evidence for open demergers.
- A dated official face-value history (needed for percentage dividends).
- Dated BSE code-to-symbol and ISIN history for dates other than master capture dates.
- Official suspension records.
- Daily quotation identity retained per trading date.
- Official BSE daily files for 16 April to 15 May 2026 (TIL), supplied locally by the owner.
