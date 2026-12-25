# Pending NSE dividends: how many could be approved · result · 25 December 2026 IST

Result of the [count plan](../plans/2026-12-25_IST_NSE_DIVIDEND_COUNT_PLAN.md). Measured on a disposable copy of `EOD DATABASE` made on 25 December 2026, 09:48 IST. **Nothing was approved. No rule, saved factor, price or actual database file changed.**

**Update, same day:** recommendation 1 is done, see the [change record](../changes/2026-12-25_IST_DIVIDEND_REPEATED_RECORDS.md). With the new rule 880 are accepted, not 881: HIRECT stays refused because its two records differ in the company name. Recommendations 2 and 3 are done too: [NSE dividends can become Ready](../changes/2026-12-25_IST_NSE_DIVIDENDS_READY.md). All 878 were approved in the actual database the same day.

## Result

| Question, for the 3,675 pending NSE dividends | Accepted |
| --- | ---: |
| **A** · Existing approval rules, as they are | **151** |
| **B** · The same rules, with identical repeated NSE records counted as one | **730 more** |
| **A and B together** | **881** |
| **C** · Newer CA-04 conditions | **0** |

- **The 730 are all recent:** ex-dates from 12 June to 23 October 2026. By month: June 66, July 253, August 230, September 171, October 10.
- **The 151:** 141 are from August and September 2013, 5 from 2014 to 2018, 5 from November and December 2026.
- Of the 268 pending NSE dividends in July 2026, 253 are held only by the repeated records and B1. One NSE dividend of that month is saved.

## Why 730 are refused: a rule gap

The approval rule asks for exactly one official NSE record. Each Fetch saves a new record when the web address differs, and the address contains the date range of the Fetch. The Fetch of 23 October 2026 covered 1990 to 24 October 2026 again, so notices fetched earlier got a second record. The rule reads two records as a doubt, even when they are identical.

799 notices have such a pair. Symbol, ISIN, ex-date, record date and wording are the same in every pair. With one record each, 730 are accepted and 69 still fail another check.

**This will happen again.** Any later Fetch over the same dates with a different range can turn an acceptable dividend into a refused one.

## What stops the other 2,794

| First reason | Notices |
| --- | ---: |
| Company identity not proven | 1,432 |
| Wording not recognized | 639 |
| Paid per unit, or cash mixed with something else | 211 |
| Official record under another symbol or ISIN | 165 |
| Special or inclusive total | 131 |
| Saved amount differs from the notice | 83 |
| Another notice on the same date | 53 |
| Prices around the ex-date missing or too old | 34 |
| Unclear ISIN along a rename | 24 |
| Several payments, or combined with another action | 22 |

- **Identity:** 1,259 of the 1,432 belong to companies that are no longer active. The other 173 changed their ISIN since.
- **Wording:** many are plain dividends in old short forms, for example "Agm/Fin Div-Rs.2/- Per Sh".
- **Amount:** these refusals are right. CRISIL, 26 July 2011: the notice says Rs 27.50, but 2.00 was saved, taken from "2nd".

## Why C accepts none

C needs a dated official identity record. The database holds almost none for NSE: 53 of the 3,675 are verified, and none of those has a usable price window. The rights survey of 23 December gave the same picture for splits and bonuses that are already approved. C cannot be used as an approval route yet.

## Checks

| Check | Result |
| --- | --- |
| All 3,675 notices have an answer, none failed | PASS |
| Saved adjustments, prices and approvals in the copy the same before and after each run | PASS |
| Actual database files and all 34,133 raw price files unchanged, application closed | PASS |
| Previous close, date and factor of all 881 recalculated from the raw price files without application code | PASS, 861 under today's symbol and 20 under a saved former symbol |
| Saved cash equals the amount in the notice, all 881 | PASS |
| Another dividend notice, split, bonus or demerger on the same date, or a saved dividend within 10 days, all 881 | None found |
| 20 accepted notices read one by one | PASS |
| 10 refused notices read one by one | The reasons are right by the rules. One, WOCKPHARMA of 17 April 2008, is a plain dividend refused only for "Pr Sh" |

**Changes to the plan.** C accepted nothing, so the sample was 20 accepted and 10 refused notices. The test ran in this session's worktree (`8fc704e7`) and not in a fresh one. Its backend differs from `main @ dcb63197` only in rights and intraday scan code.

**One accepted notice needs a decision.** JISLDVREQS, 12 September 2013, Rs 0.50, is a share with different voting rights. The dividend rule accepts it; the split and bonus rules exclude such shares.

## Effect on charts

Only charts with dividend adjustment on would change. The median dividend is 0.62% of the previous close; 16 are above 5%, the largest is EXPLEOSOL with 12.13%. The default adjusted prices leave dividends out and stay the same.

## Recommendation

1. **Fix the record rule first.** Count official records with identical facts as one. Records that differ in any fact stay a doubt. Add tests for both.
2. **Then lift B1 only for NSE dividends that pass the existing rules**, about 881 today. They become Ready; approval stays a deliberate Approve.
3. **Keep the hold** for BSE dividends and for everything the rules refuse. Leave the CA-04 route off.
4. **Later, if wanted:** read the old short wordings (639), then identity of inactive companies (1,259).

Lifting B1 without step 1 would release only 151, and a later Fetch could take recent ones back.

## Evidence

`E:\TA Projects\EOD Charting Platform\tmp\fixtures\nse-dividend-count-20261225.094807\`

- `accepted-881.csv`: the accepted notices with notice text, cash, previous close, factor and the price move on the ex-date.
- `full-A-C.jsonl` and `B.jsonl`: one line per notice with every answer.
- `B-removed-evidence.csv`: the 799 records removed in the copy for answer B.
- `nse_dividend_count_trial_tests.rs`: the temporary test. It was removed from the source.
- `COPY-db`: the disposable copy. It can be deleted when the owner agrees.
