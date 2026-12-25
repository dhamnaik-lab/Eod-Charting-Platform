# NSE dividends can become Ready again · 25 December 2026 IST

The owner lifted the B1 hold of 13 December 2026 **for NSE dividends that pass the approval rules**. BSE dividends and refused dividends stay on hold. Follows from the [count](../audits/2026-12-25_IST_NSE_DIVIDEND_COUNT_RESULT.md) and the [repeated record rule](2026-12-25_IST_DIVIDEND_REPEATED_RECORDS.md).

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

**Time.** In the slow test build the first check of the 1,855 dividends took about 4 minutes, and about 3 minutes when nothing had changed. The time in the application is not measured yet; expect Load & Validate to take longer than before.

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

## To check after a rebuild

1. Run Load & Validate. About 880 NSE dividends become Ready, most of them with ex-dates from June to October 2026. Note how long it takes.
2. Open Details of one, for example EVEREADY, 4 August 2026, Rs 2.50. It is Ready, with no text about a hold.
3. Filter Dividends under Deferred. BSE and refused dividends show a reason.
4. Approve **one** dividend first. Look at its chart with dividend adjustment on and off, then use Revoke if it is not right.
5. Approve the rest only when that is right. Back up the database first.

- **Backups (in the worktree `.claude/worktrees/pure-deterministic-rust-a2626b/backups`):** `pre_opencode_changes_20261225_103343_nse_dividend_hold_lifted`.
- **Evidence:** `E:\TA Projects\EOD Charting Platform\tmp\fixtures\nse-dividend-count-20261225.094807\`: `approval-trial.log`, `approval-trial.jsonl` and the trial source. The first trial is `approval-trial-1.log`.
- **Recovery:** revert this change; pending dividends go back to Deferred. Dividends approved in the meantime stay saved and can be revoked one by one in Approved history.
