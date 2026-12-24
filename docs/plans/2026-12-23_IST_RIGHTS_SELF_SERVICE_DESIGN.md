# Finish a rights notice inside the application · design · 23 December 2026 IST

**Status: approved by the owner, including the revised rule 5 (24 December 2026). Steps 1 to 3 are done and tested in the application (24 December 2026); one small fix to step 3 waits for the next build: see the change records of [step 2](../changes/2026-12-24_IST_RIGHTS_TERMS_V2.md) and [step 3](../changes/2026-12-24_IST_RIGHTS_COMPLETE_NOTICE.md). Step 4 is next.**

**Goal.** The owner can finish a rights notice in the application, without AI, a developer or a script. The application finds what it can, asks only for what is missing, remembers the answer, and the owner approves. This continues the [independent operation plan](2026-12-18_IST_CA_INDEPENDENT_OPERATION_PLAN.md) and [CA-05](../changes/2026-12-22_IST_CA_05.md).

## What the records show

Read-only count on the acceptance test copy of the database (23 December 2026). 511 rights notices are open and none has ever been approved.

**NSE, 413 notices.** 371 of them state the ratio and the premium. The only missing fact is the share's **face value**: issue price = face value + premium.

| The 371 notices with ratio and premium | Notices |
| --- | ---: |
| Face value found in local official files, and the result agrees with the ex-date price within 10% | 250 |
| More new shares than held, so the direction of the ratio must be confirmed | 41 |
| No saved prices around the ex-date | 39 |
| No face value found locally | 20 |
| Result disagrees with the ex-date price by more than 10% | 11 |
| Issue price is not below the market price | 10 |

The other 42 NSE notices: 14 ratio only, 5 at par, 5 without terms, 18 mixed with another component or not ordinary shares.

**BSE, 98 notices.** All say only "Right Issue of Equity Shares". 15 match an NSE notice for the same company and date. The other 83 need the ratio and the price from the BSE notice.

**For the future.** Of 134 rights notices in the last 12 months, 98 were BSE and 35 were NSE with a premium. New NSE notices should mostly need only a review; BSE ones need two numbers typed in, about 80 a year.

**Limits of these counts.** They do not test event-date identity, so a notice with complete terms can still stop there. Agreement with the ex-date price is a cross-check, never the source of a term. The face value was taken from a later saved split when there is one, otherwise from the NSE or BSE securities list, which gives today's value.

## Step 1 result

Tested on a database copy; the actual database was not opened. For the 250 notices the ratio and calculated issue price were filled in and each was approved through the application's own backend approval.

| Check | Result |
| --- | --- |
| Refused before the terms were filled in | 250 of 250 |
| Approved after | 250 of 250 |
| Every bar before the ex-date divided by the factor, every later bar unchanged | 250 of 250 |
| Stored adjusted file current; raw price file unchanged | 250 of 250 |
| Median price jump on the ex-date | 5.3% before, 1.9% after |

The 250 were chosen because the calculated factor agreed with the ex-date price, so the smaller jump is expected and is not separate proof. Undoing an approval was not tested.

**Identity is the real limit.** Under the formal rule (`CA_EVENT_DATE_IDENTITY_V2`) only 6 of the 511 notices are verified, and only 3 of the 1,648 splits and bonuses already approved. It needs an official record captured on or before the ex-date, and older notices were collected later. Requiring it would block almost every existing rights notice.

A practical check on the same 250:

| Local records | Notices |
| --- | ---: |
| Consistent: symbol and ISIN match, no symbol change since, one ISIN on record, no rival security | 165 |
| ISIN differs from the local instrument | 62 |
| Symbol changed on or after the ex-date | 17 |
| More than one possible security | 6 |

**The backend does not check this.** It approved all 250, including the 85 that are not consistent. The new check must be in the backend, not only on the screen.

**NSE does send a face value**, but it is today's value. For the REFEX notice of June 2020 it now says 2, while the face value then was 10. It is safe to save for new notices and wrong for older ones after a split.

**CENTRLROAD (#32772)** dates from 1997 and has no saved prices, so it affects no chart. Its fault still matters for new notices: "At Rs 30 Premium" is stored as an issue price of 30.

## Rules

`CA_RIGHTS_TERMS_V2`, replacing V1:

1. A premium alone still never establishes the price.
2. The face value may come from, in this order:
   1. the notice, a value the owner entered from an official document, or NSE's face value when it was collected on or before the ex-date;
   2. the "old" face value of the first saved split after the ex-date, or the "new" face value of the last one before it;
   3. the official securities list, only when no later change is saved.
3. A face value from 2.2 or 2.3 is a **proposal**. It is shown with its source and needs the price cross-check to agree within 10%. Otherwise the owner must confirm it.
4. Two sources that disagree put the notice on hold and show both.
5. A rights notice is Ready only when its terms are established, prices are saved before and on the ex-date, and its identity is either:
   - **verified** by the formal rule; or
   - **consistent** with the local records, as defined in the step 1 result, with the ex-date price agreeing within 10%. Details then says "Consistent with local records, not formally proven".

   Every other notice stays on hold until the owner confirms the company. The backend enforces this at approval.
6. Stored factors taken from a price drop ("EOD-implied") are never used for approval.
7. A number worded as a premium is never stored as the issue price.
8. Nothing is approved automatically. The backend rechecks at approval, as now.

## What the owner sees

In Details, the rights hold gets one new step, **Complete this notice**. It opens a short form with what is known already filled in:

| Field | Filled from |
| --- | --- |
| New shares : shares held, in words ("3 new for every 10 held") | notice |
| Premium | notice |
| Face value, with its source | the rules above |
| Issue price | calculated, or typed |
| Where it was found (required for a typed value) | owner: document name or link, and date |

Below the form: the price before the ex-date, the calculated price after rights, the adjustment factor, and whether the ex-date price agrees.

- **Save terms** saves the facts. It does not approve.
- **No official proof available** keeps the notice on hold with the owner's reason and takes it out of the work list. It can be reopened.
- **Undo** restores the terms from before the last save, while the notice is not approved.

A list, **Proposed rights terms**, shows the notices the application could complete by itself, so the owner can review them together. Approval stays in Approve Ready with its confirmation.

## What the application remembers

- A confirmed face value belongs to the security (ISIN) and a date. Later notices of the same security reuse it until a face-value change is saved.
- The BSE and NSE notices of one event share the confirmed terms, when the ISIN and the ex-date both match.

**Dropped from the first idea: learning notice wording.** The application already reads the ratio and premium wording used by almost all NSE notices. The remaining wordings are few and different from each other, so the form covers them with less risk.

## Storage and code

- **No new table.** Each saved answer is a new row in `corporate_action_import_evidence`, with source `OWNER_CONFIRMED_TERMS` and the terms, document and date as JSON. Rows are added, never overwritten.
- **Terms for approval.** In the same transaction the notice receives the ratio and the issue price, and its EOD-implied factor is cleared. The earlier values are kept in the evidence row, for Undo.
- **Reuse.** The calculation, the checks and the reader exist: `rights_demerger.rs` in the India plugin and `preview_corporate_action_official_terms`. The new write command takes the price-store permit and requires the expected database path, like approval does.
- **Recheck.** The rule version is part of the saved-check key, so the first Load & Validate afterwards checks everything once.
- **Raw `.eod` files, the ledger, existing approvals and dividend deferral are untouched.**

## Steps

Each step is one pull request that the owner can test and stop after.

| Step | Work | Done when |
| --- | --- | --- |
| 1 | Done. Prove the path on a database copy and count how many notices pass identity | See Step 1 result |
| 2 | Done, merged. Rules V2 and the proposed face value, read-only in Details. Save NSE's face value with new notices. Refuse a premium as the issue price. Read "@ Par Rs 10" (ALOKTEXT) | Details shows the proposed terms with sources; no terms are saved |
| 3 | Done, merged and tested in the application. The identity check in the backend, the form, Save terms, Undo, and No official proof available | The owner completes a BSE notice alone |
| 4 | The Proposed rights terms list, and reuse of confirmed values | A second notice of the same security needs no typing |

**Afterwards, each with its own design:** the same form for the 24 demergers (cost split), and one-time confirmation of company identity for the open splits and bonuses.

## Decisions for the owner

The owner approved all three on 24 December 2026. Decision 2 replaced an earlier recommendation that step 1 showed does not work.

1. **May a face value from the official securities list be proposed for an old notice**, when no later change is saved and the ex-date price agrees within 10%? Recommended: yes, as a proposal the owner reviews. Without it, about 220 more notices need a typed value.
2. **May a rights notice be Ready when its identity is consistent with the local records but not formally proven?** Recommended: yes, as in rule 5. 165 of the 250 notices would pass and 85 stay on hold. With formal proof only, almost none would pass.
3. **Is a typed value enough with a document name or link and a date**, without attaching the file? Recommended: yes.

## Risks

- A face value changed without a saved split would give a wrong proposal. The price cross-check catches large errors, not small ones.
- Rights factors change the prices before the ex-date on normal adjusted charts. Indicators, scans and alerts can change. The review list must show the factor.
- "Consistent" is weaker than proof. A symbol reused by another company, with no trace in the local records, would not be noticed. The price agreement on the ex-date reduces this risk but does not remove it.
- BSE notices still need typing. Reading them from the BSE document automatically is possible later, but it depends on the BSE site.

## For new notices

A notice fetched on or before its ex-date gives the formal identity proof and the right NSE face value. Fetching at least once a week, before ex-dates, therefore avoids most of these holds.

## Evidence

`E:\TA Projects\EOD Charting Platform\tmp\fixtures\rights-self-service-step1\`: the survey, the terms used, the 250 results and the test source. The live NSE read covered four short date ranges and used no database.
