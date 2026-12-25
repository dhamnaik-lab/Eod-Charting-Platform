# NSE dividends can become Ready again · 25 December 2026 IST

The owner lifted the B1 hold of 13 December 2026 **for NSE dividends that pass the approval rules**. BSE dividends and refused dividends stay on hold. Follows from the [count](../audits/2026-12-25_IST_NSE_DIVIDEND_COUNT_RESULT.md) and the [repeated record rule](2026-12-25_IST_DIVIDEND_REPEATED_RECORDS.md).

**Status:** merged on `main @ e65afad6` ([PR #367](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/367), 25 December 2026) and [tested in the application](#result-in-the-application). 878 dividends are approved in the actual database.

**Approval stays a deliberate step.** Load & Validate only checks. A dividend is saved after the owner confirms it in Approve Ready, and the backend checks it again at that moment. No automatic approval setting was enabled.

## What the owner sees

| Dividend | Before | Now |
| --- | --- | --- |
| NSE, passes the rules | Deferred, not checked | **Ready** |
| NSE, refused, new prices could help | Deferred | Waiting, with the reason |
| NSE, refused for another reason | Deferred | Deferred, with the reason in plain words |
| NSE, company inactive, not matched, or no clear amount | Deferred | Deferred, with the reason |
| BSE | Deferred | Deferred: "BSE dividends cannot be approved yet" |

Details of an NSE dividend shows the answer of the approval rules. The stricter CA-02 and CA-04 checks do not decide, so they moved to Technical details.

## What changed

- **Which dividends are checked:** exchange NSE, from the NSE Fetch, amount read, status pending, company active. The backend decision ([import_decision.rs](../../crates/eod-plugin-india-ca/src/import_decision.rs)) and the renderer ([corporateActionDividendHold.ts](../../src/plugins/india-ca/corporateActions/legacy/corporateActionDividendHold.ts)) use the same facts.
- **Two more rules for approval** in [auto_approval.rs](../../src-tauri-shell/src/database/corporate_action_imports/auto_approval.rs):
  - only ordinary equity shares pass, so shares with different voting rights such as JISLDVREQS stay on hold;
  - the saved rename history must name the same current symbol.
- **After an approval** the list is refreshed without the dividends on hold. They were never checked, and asking for their result would have stopped the refresh.

## A fault found by the trial

CARYSIL, 15 September 2026, passed the rules but could not be saved: its rename history names the old symbol ACRYSIL as the current one. The refusal took the whole batch of up to 100 dividends back with it. The second new rule now holds such a dividend before it becomes Ready. It was the only one of 879. The wrong history row itself is not changed; correcting it is a separate identity task.

## Trial on a database copy

The whole path was run on the disposable copy of 25 December 2026, 09:48 IST. The actual database was not opened.

| Step | Result |
| --- | --- |
| Open dividends | 14,157: 1,855 checked, 12,302 stay on hold unchecked (2,075 of them BSE) |
| Ready after the check | **878** |
| Approved in batches of 100 | 878 of 878 |
| Saved factor, amount and "volume not adjusted" | Right for all 878 |
| Charts with dividend adjustment, 796 companies | Every earlier bar divided by the factor, every later bar unchanged |
| Charts without dividend adjustment | Unchanged |
| Raw price files | Unchanged |
| Approving the same 100 again | Nothing written |

The 878 are 880 from the count, less JISLDVREQS and CARYSIL.

**Time.** In the slow test build the first check of the 1,855 dividends took about 4 minutes, and about 3 minutes when nothing had changed. The time in the application is below.

## Checks

| Check | Result |
| --- | --- |
| `rustfmt --edition 2021 --check` on the changed Rust files | PASS |
| India plugin tests | PASS, 165 |
| Backend `database::corporate_action` tests | PASS, 653, 20 ignored |
| Renderer type check | PASS |
| Renderer tests: plugins, components, platform, app | PASS, 1,963, 1 skipped |
| Trial on the copy | PASS |

The test that pins the text of the dividend rule was updated on purpose, because the two new rules change it. Cargo ran from the worktree with `--target-dir` set to the shared project `target`.

## Result in the application

Tested by Claude on 25 December 2026 on the **actual database** `EOD DATABASE` and the owner's normal profile, at the owner's request. Build `20261225.121236`, SHA-256 of `EOD Chart.exe` `5CE41033414F6E864230135A1F1A92F0C3497C9B5F61A05451E417E58C13FFEC`. The owner agreed first to one approval and then to the other 877.

| Check | Result |
| --- | --- |
| Load & Validate | PASS, 7 minutes 17 seconds, about 3 of them for the 1,855 dividends. No stored result was reused, because the rules version changed |
| Dividends: Ready, waiting, on hold | PASS, 878, 34 and 13,245. The 878 are the same as in the trial |
| EVEREADY, 4 August 2026: Ready, no text about a hold, factor 1.007079 | PASS |
| BSE dividends, JISLDVREQS and CARYSIL: on hold with the reason | PASS |
| Approve EVEREADY alone: 1 adjustment saved, the other Ready actions kept without another Load & Validate | PASS |
| Approve the other 877 through "Approve all filtered Ready" with Types set to Dividends | PASS, 877 of 877, none failed. 4 minutes 36 seconds with the refresh of the list |
| Every saved factor recalculated from the raw price files | PASS, 877 of 877, 20 of them under a former symbol |
| Earlier adjustments, raw NSE price files (9,110) and default adjusted files | PASS, unchanged |
| Charts: EVEREADY 3 August 355.65 → 353.15, EXPLEOSOL 30 July 906.60 → 796.60 with dividend adjustment on; the ex-date and adjustment off unchanged | PASS |
| Factor in the approval confirmation | **FAIL**, "Price factor unknown". Fixed, see below |

**The fault.** The confirmation did not get the values of the dividend check. It now shows the factor and the calculation, for example "Price factor 0.992971" and "(355.65 − 2.5) ÷ 355.65 · close of 2026-08-03" (`CorporateActionClassicWorkspace.tsx`, `CorporateActionHostDialog.tsx`, with a test). The saved values were right. The fix is merged on `main @ 36963f72` ([PR #370](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/370)) and not tested in the application yet.

**Take care with the Ready list.** It also held two BSE bonuses of 18 December 2026, SOBME and CHOICEIN. They were left out by the Types filter and are not approved.

- **Backup of the database before the 877 approvals:** `E:\TA Projects\EOD Charting Platform\backups\EOD-DATABASE-before-877-dividends-20261225`.
- **Evidence:** `E:\TA Projects\EOD Charting Platform\tmp\fixtures\nse-dividends-app-test-20261225.121236\`: `screens` and the database state before and after each step.

## To check after a rebuild

Steps 1 to 5 were done on 25 December 2026, see above. After the next rebuild, only the factor in the confirmation is left to check, at the next dividend.


1. Run Load & Validate. About 880 NSE dividends become Ready, most of them with ex-dates from June to October 2026. Note how long it takes.
2. Open Details of one, for example EVEREADY, 4 August 2026, Rs 2.50. It is Ready, with no text about a hold.
3. Filter Dividends under Deferred. BSE and refused dividends show a reason.
4. Approve **one** dividend first. Look at its chart with dividend adjustment on and off, then use Revoke if it is not right.
5. Approve the rest only when that is right. Back up the database first.

- **Backups (in the worktree `.claude/worktrees/pure-deterministic-rust-a2626b/backups`):** `pre_opencode_changes_20261225_103343_nse_dividend_hold_lifted`.
- **Evidence:** `E:\TA Projects\EOD Charting Platform\tmp\fixtures\nse-dividend-count-20261225.094807\`: `approval-trial.log`, `approval-trial.jsonl` and the trial source. The first trial is `approval-trial-1.log`.
- **Recovery:** revert this change; pending dividends go back to Deferred. Dividends approved in the meantime stay saved and can be revoked one by one in Approved history.
