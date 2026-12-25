# Dividend adjustments apply in a fixed order · 25 December 2026 IST

**Status:** merged on `main @ 6fd26fd1` ([PR #372](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/372), 25 December 2026). Not tested in the application; no price on a chart changes.

## The fault

`build_readable_adjustment_actions` in [eod_data.rs](../../src-tauri-shell/src/database/eod_data.rs) grouped dividends by ex-date in a `HashMap` and then looped over it. The loop order could change from one read to the next, so the same factors were multiplied in another order. The last digit of the combined factor could then differ between two reads of the same data.

## The change

The group is now a `BTreeMap`. Dividends always apply oldest ex-date first, after splits, bonuses, rights and demergers, in every read. The factor formulas, saved factors, the sum of several dividends on one date, rounding and raw `.eod` files are unchanged.

The two `by_date` maps for price bars in the same file stay as they are. Their rows are sorted by date before use.

No rebuild of the default adjusted files is needed, because they leave dividends out.

## Comparison on the actual prices

All 1,265 NSE companies with dividends on two or more dates and at least three saved adjustments, read-only from `EOD DATABASE`. The sorted order was compared with three random orders for each company.

| | |
| --- | ---: |
| Daily bars | 4,643,693 |
| Prices compared | 55,724,316 |
| Bar and order pairs where the last digit of the factor differed | 5,864,799 |
| **Prices on a chart that changed (4 decimals)** | **0** |

The comparison repeats the calculation outside the application, by symbol. It does not follow renamed companies.

## Checks

| Check | Result |
| --- | --- |
| `rustfmt --edition 2021 --check` | PASS |
| New test: twelve ex-dates given newest first, with a split among them, come back oldest first, and the combined factor is the same to the last bit in 50 reads | PASS |
| Backend `database::` tests | 1,505 passed, 1 failed, 40 ignored |

The failure is `intraday_bar_store::symbols_and_months_are_found_from_the_folders`. It creates a folder named `CON`, which Windows reserves, and was already [known](2026-12-22_IST_CA_ACCEPTANCE_FIXES.md).

- **Backup (in the worktree `.claude/worktrees/pure-deterministic-rust-a2626b/backups`):** `pre_opencode_changes_20261225_140318_dividend_date_order_files`.
- **Recovery:** revert this change.
