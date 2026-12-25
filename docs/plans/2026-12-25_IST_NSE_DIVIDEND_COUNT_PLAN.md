# Count the pending NSE dividends that could be approved · plan · 25 December 2026 IST

**Status: approved by the owner and done on 25 December 2026. See the [result](../audits/2026-12-25_IST_NSE_DIVIDEND_COUNT_RESULT.md).** The text below is the plan as it was approved.

**Goal.** Find out how many pending NSE dividends could be approved if the B1 hold were lifted, and what stops the others. The owner can then decide about B1 with real numbers.

**Not part of this plan.** No approval, no change to B1 or to any rule, no BSE dividends, no portable build, no write to the actual database.

## What is already known

Read-only count on the database copy of 24 December 2026, 10:38 IST (`tmp/fixtures/rights-step3-app-test-20261224.103248/ACTUAL-before`).

| Open dividends | Notices | In this count? |
| --- | ---: | --- |
| NSE, pending and parsed | 3,675 | **Yes** |
| NSE, company not resolved | 5,527 | No, needs identity work first |
| NSE, wording needs review | 2,817 | No, the amount is mostly missing |
| NSE, ISIN mismatch | 63 | No |
| BSE | 2,075 | No, has no approval route |
| **Total** | **14,157** | |

14,615 NSE dividends are already in the adjustment ledger. The 3,675 are what was left over.

**2,783 of the 3,675 were already checked** by the existing approval rules on 6 to 9 November 2026. **None was eligible.** The other 892 have no stored result.

| First reason stored for the 2,783 | Notices |
| --- | ---: |
| Company identity not proven | 1,068 |
| Not exactly one official NSE record | 746 |
| Wording or amount not a simple cash dividend | 746 |
| Prices around the ex-date missing or not usable | 162 |
| Another notice on the same date | 50 |
| Unclear ISIN along a rename | 11 |

**One reason looks like a rule gap, not missing proof.** 650 of the 746 notices without "exactly one official record" have two records with the same symbol, ISIN, ex-date and wording. NSE was simply fetched twice. Example: EVEREADY, 4 August 2026, Rs 2.50, saved on 14 August and again on 23 October. 98 of the 892 unchecked notices have the same pattern.

**Limit of these numbers.** The rules stop at the first failure, so a notice can have more problems behind the stored one. The results are also from November, before the December identity and price rules.

## What will be measured

Each of the 3,675 notices gets three answers.

| | Question | How |
| --- | --- | --- |
| **A** | Would the existing approval rules accept it today? | [`evaluate_simple_cash_dividend_prepared_scope_in_connection`](../../src-tauri-shell/src/database/corporate_action_imports/auto_approval.rs) |
| **B** | Would they accept it if identical repeated NSE records counted as one? | The same function, after the repeated records are reduced to one **in the copy only** |
| **C** | Does it meet the newer CA-04 conditions? | [`snapshot_with_identity`](../../src-tauri-shell/src/database/corporate_action_imports/import_decision.rs), field `dividendEvaluation` |

B needs no rule change. It only shows what such a change would be worth.

## Steps

1. **Start from current `main`.** This worktree is behind it. Use a fresh worktree. The dividend rules themselves did not change between the two.
2. **Make a disposable copy** while the application is closed. Copy the database with the SQLite backup function, opened read-only, plus the price files, `database.json` and `reference-data`, to `tmp/fixtures/nse-dividend-count-<time>/COPY-db`. Add a marker file. A full copy was 2.3 GB before; 35 GB is free. Record checksums of the actual database files.
3. **Add one temporary test file**, never committed, in the way of the [rights trial](2026-12-23_IST_RIGHTS_SELF_SERVICE_DESIGN.md) of 23 December. It is ignored by normal test runs, refuses a folder without the marker, and opens the copy read-only for A and C. It writes one result line per notice.
4. **Pilot with 100 notices** from different years. Check the output and measure the speed before the full run.
5. **Run A and C** for all 3,675, in batches of up to 100 (the limit of the function).
6. **Run B** for the notices with identical repeated records, after reducing those records in the copy.
7. **Check 30 notices by hand:** 10 accepted by A or B, 10 where A or B disagrees with C, 10 refused. Compare the notice text, the amount and the raw prices around the ex-date.
8. **Write the report** with the totals, the reasons, the years, the list of accepted notices and a recommendation. Remove the temporary test file. Keep the results; delete the copy only when the owner agrees.

## The count is valid only if

- The answers add up to every pending NSE notice in the copy, and no notice ends as `FAILED`.
- Approvals, saved factors and prices in the copy are the same before and after A and C.
- The actual database files have the same checksums before and after, with the application closed.
- About 60 pending notices share a symbol or ISIN and ex-date with a saved dividend. None of them may be accepted without a check that it is not a second copy of the same payment.

## What the result will decide

| If the count shows | Then |
| --- | --- |
| A is close to zero | Lifting B1 alone gives almost nothing. Keep it. |
| B is much larger than A | Propose a small rule change: identical official records count as one. Separate approval and tests. |
| C accepts notices that A and B refuse | Compare the two rule sets before any route is enabled. |
| Identity stays the main reason | Improve company identity first. This would also help the 5,527 unresolved notices. |

Even with a good result, dividends are approved only by a deliberate Approve, and the default adjusted prices still leave dividends out.

## Risks

- **Old proofs tied to a folder.** A result that depends on the database path could differ on a copy. Step 7 looks for this.
- **The copy ages.** The numbers are valid for its date only.
- **Disk and build.** The test build uses the shared `target` folder. No second build folder is created.

## Approval needed before the start

1. Read the actual database once to make the copy, with the application closed.
2. Add the temporary test file and compile the test build in the shared `target`.
3. Change the evidence records inside the disposable copy for answer B.
