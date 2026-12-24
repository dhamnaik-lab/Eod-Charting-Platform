# Rights notices show a proposed issue price · 24 December 2026 IST

Step 2 of the [rights self-service design](../plans/2026-12-23_IST_RIGHTS_SELF_SERVICE_DESIGN.md). Details now shows the full issue price the application can work out by itself, with its source. **It is only shown.** No terms are saved, no notice becomes Ready and no adjustment changes.

**Status:** merged on `main @ 8fc704e7` ([PR #346](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/346), 24 December 2026). Tested in the application on 24 December 2026, build `20261224.103248`, on the actual database: all three checks below PASS.

## What changed

| Area | Behaviour now |
| --- | --- |
| Details, rights terms | "Proposed by the application · not saved": face value with its source and date, proposed issue price, calculated price after rights, and how far the ex-date price is from it |
| Sources of the face value | the NSE value saved with the notice; the saved split just before or after the ex-date (NSE or BSE row); the NSE and BSE securities lists in `reference-data`, matched by ISIN |
| When today's lists are not used | a later split is saved or waiting for approval, or a split falls on the ex-date |
| Sources that disagree | new hold `FACE_VALUE_CONFLICT`; every value is shown and no price is proposed |
| New NSE rights notices | the face value NSE sends is saved with them. It establishes the price only when the notice was collected on or before its ex-date, because NSE sends today's value |
| Premium wording | "Rs 30 Premium", "Prem@Rs.44" and "Premium Rs 0" are read. A premium is never stored as the issue price, and the backend refuses to approve one that was |
| "@ Par Rs 10" | read as an issue price of 10. "At par" alone needs only the face value |
| Rights with a dividend, warrants or debentures | held as mixed terms in more wordings |

The rules version is now `CA_RIGHTS_TERMS_V2`. **The first Load & Validate after the update checks every notice once**, which takes about as long as a full recheck.

## Result on a database copy

A read-only run over the 511 open rights notices:

| Result | Notices |
| --- | ---: |
| A price is proposed | 365 |
| The ex-date price agrees within 10% | 317 |
| Of those, no other question about the terms (ratio direction, mixed terms, type of share) | 277 |
| Sources disagree (TATASTLBSL, 2013) | 1 |

Step 1 had estimated 250. The difference comes from wordings that are now read and from using BSE split rows. For CCAVENUE (June 2025) the step 1 estimate of 19 was wrong; the rules propose 10.

These notices still stop at identity. The identity check, saving and approval came with [step 3](2026-12-24_IST_RIGHTS_COMPLETE_NOTICE.md).

## Why the face value is saved for rights only

The dividend rules require exactly one matching evidence row per notice. Changing the saved form of a dividend notice would add a second row at the next Fetch and make it ineligible.

A rights notice that is fetched again gets one more evidence row, once.

## Files

- Rules: `crates/eod-plugin-india-ca/src/rights_demerger.rs`, `corporate_action_parsing.rs`.
- Backend: `src-tauri-shell/src/database/corporate_action_imports.rs`, and `corporate_action_imports/rights_demerger.rs`, `import_decision.rs`, `validation_plan.rs`.
- Interface: `src/plugins/india-ca/corporateActions/workspace/importDecision.tsx`, `guidedException.ts`, `src/types/desktop.ts`.
- Tests beside each of them.

## Checks

Run by Claude on Windows, 24 December 2026:

| Check | Result |
| --- | --- |
| Rustfmt `--check`, shell database modules and India plugin | PASS |
| India plugin crate | 153 passed |
| Backend `corporate_action`, `adjusted_eod`, `instrument_mutations`, `india_plugins` | 703 passed, 0 failed, 21 ignored |
| Renderer typecheck | PASS |
| Renderer `src/plugins/india-ca` | 623 passed |

The full backend and renderer suites were not run.

## To check after a rebuild

Result of 24 December 2026: 1 PASS, 2 PASS (after Retry verification), 3 PASS: after the first Load & Validate only two BSE bonuses were Ready. Evidence: see the [step 3 record](2026-12-24_IST_RIGHTS_COMPLETE_NOTICE.md#result-in-the-application).

1. In Details, use Retry verification on ADANIENT (17 November 2025): face value 1, proposed price 1,800, not saved.
2. ALOKTEXT (15 February 2013): full issue price 10, stated in the notice.
3. Ready stays as before: no rights notice becomes Ready.

- **Backup (in the worktree `.claude/worktrees/remove-entire-0e8ecf/backups`):** `pre_opencode_changes_20261224_005739_rights_terms_v2`.
- **Evidence:** `E:\TA Projects\EOD Charting Platform\tmp\fixtures\rights-self-service-step1\survey-step2.jsonl` and the test source beside it.
- **Recovery:** revert this change. Saved NSE face values stay in the evidence rows and are ignored.
