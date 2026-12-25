# Dividends: identical repeated NSE records count as one · 25 December 2026 IST

Follows from the [count of pending NSE dividends](../audits/2026-12-25_IST_NSE_DIVIDEND_COUNT_RESULT.md). **Status:** merged on `main @ e65afad6` ([PR #367](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/367), 25 December 2026). **This step alone changes nothing on the screen.** B1 was lifted for NSE dividends in the [next step](2026-12-25_IST_NSE_DIVIDENDS_READY.md).

## The fault

The dividend approval rule needs exactly one official NSE record. A Fetch over another date range saves the same notice again, because the range is part of the NSE address. The rule read two identical records as a doubt and refused the dividend. The full Fetch of 23 October 2026 did this to 799 pending notices.

## The change

In `load_exact_simple_cash_dividend_official_evidence` ([auto_approval.rs](../../src-tauri-shell/src/database/corporate_action_imports/auto_approval.rs)), repeated records count as one only when **all** of these hold:

- every record came from the official NSE corporate actions address over https and has a capture time;
- the saved symbol, ISIN and ex-date are the same;
- the whole saved notice is the same: symbol, ISIN, company name, ex-date, record date and wording.

Any difference still refuses the dividend. The first record stays the one an approval cites, so a later Fetch does not change it. No record is deleted or changed.

Stored dividend results get a new version (`dividend-validation-algorithm/v2` in [dividend_validation_cache.rs](../../src-tauri-shell/src/database/corporate_action_imports/dividend_validation_cache.rs)), so the November refusals are not reused.

## Result on a database copy

All 3,675 pending NSE dividends, on the disposable copy of 25 December 2026, 09:48 IST.

| | Before | After |
| --- | ---: | ---: |
| Accepted by the approval rules | 151 | 880 |
| Refused | 3,524 | 2,795 |

- 729 dividends are newly accepted. None that was accepted before is refused now.
- The count predicted 730. HIRECT, 4 August 2026, stays refused because the company name differs between its two records. The count had ignored the company name.
- Saved adjustments, prices and approvals in the copy were the same before and after.

## Checks

| Check | Result |
| --- | --- |
| `rustfmt --edition 2021 --check` on both files | PASS |
| `cargo test --lib -- dividend` | PASS, 173 passed, 7 ignored |
| Backend `corporate_action_imports::` tests | PASS, 637 passed, 20 ignored |
| Recount on the copy | PASS |

New tests: two and three identical records are accepted and the first is cited, with and without an older reconstructed record; a difference in amount, company, record date, symbol, ISIN, ex-date, capture time or address is refused, whichever record differs; two records that agree with each other but not with the notice are refused. The old test that refused identical records was replaced. The check for an unofficial address still passes unchanged.

Cargo ran from the worktree with `--target-dir` set to the shared project `target`. Not run: renderer tests, because no renderer file changed.

## Not changed

B1 and its lists, the factor formula, BSE dividends, the CA-04 conditions, Fetch and saved records, raw `.eod` files, the policy name `AUTO_APPROVAL_SIMPLE_CASH_DIVIDEND_R1`.

## Next

Done the same day: B1 is lifted for NSE dividends that pass these rules, without shares with different voting rights. See the [change record](2026-12-25_IST_NSE_DIVIDENDS_READY.md).

- **Backups (in the worktree `.claude/worktrees/pure-deterministic-rust-a2626b/backups`):** `pre_opencode_changes_20261225_100543_dividend_repeated_records` and `pre_opencode_changes_20261225_101737_dividend_repeated_records_docs`.
- **Evidence:** `E:\TA Projects\EOD Charting Platform\tmp\fixtures\nse-dividend-count-20261225.094807\after-fix.jsonl`.
- **Recovery:** revert this change. Stored results are checked again by themselves.
