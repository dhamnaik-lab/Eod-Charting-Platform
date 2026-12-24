# Finish a rights notice in Details · 24 December 2026 IST

Step 3 of the [rights self-service design](../plans/2026-12-23_IST_RIGHTS_SELF_SERVICE_DESIGN.md). The owner can now complete a rights notice in the application, check the result, save it and approve it in Approve Ready. **Saving never approves.**

**Status:** merged on `main @ ef889c33` ([PR #348](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/348), 24 December 2026). Tested on database copies, and in the application window on 24 December 2026: see [Result in the application](#result-in-the-application). One small fault was found and fixed on the branch `claude/rights-step-3-app-test-d8222e`; that fix is not built yet.

## What the owner sees

In Details of an open rights notice:

| Button | What it does |
| --- | --- |
| **Complete this notice** | Opens a form with what the application already knows: ratio, premium, face value with its source, issue price. Before saving it shows the price before the ex-date, the calculated price after rights, the factor and the comparison with the ex-date price |
| **Save terms** | Stores the terms and checks this one notice again. If nothing else is open, it moves to Ready |
| **Undo last save** | Puts back the terms from before the last save, while the notice is not approved |
| **No official proof available** | Asks for a reason and moves the notice to the new status **No proof**. It can be reopened |

The form asks for more only when it is needed:

- **Document name or link, and its date:** for a value the application did not know, and for a proposed price that the ex-date price does not support.
- **Ratio:** a reason, when the direction is unclear or the ratio differs from the notice.
- **Company:** a reason, when the local records do not settle it. The open points are listed.

## When a rights notice may be approved

Rules `CA_RIGHTS_APPROVAL_V1`. The backend checks them in every approval route: single, selected, all ready, ISIN exception and price exception. The Ready list shows the same answer.

1. The terms are established and are the ones stored on the notice.
2. A price is saved on the ex-date, and one at most 7 days before it.
3. The company is one of:
   - **verified** by `CA_EVENT_DATE_IDENTITY_V2`;
   - **consistent with local records**: the symbol and ISIN in the notice match the local instrument, no symbol change is saved on or after the ex-date, one ISIN is on record, no other security claims the notice, and the ex-date opening price is within 10% of the calculated price;
   - **confirmed by the owner** with a reason. This covers only the open points shown at that moment. A new doubt needs a new confirmation.
4. The factor written must equal the factor shown, or nothing is saved.

Notices that mix rights with a dividend, warrants, debentures, bonds or preference shares, partly paid shares, and delisted or inactive symbols stay on hold, as before. Splits, bonuses and dividends are unchanged.

## How it is stored

- Each save or undo is a new row in `corporate_action_import_evidence` with source `OWNER_CONFIRMED_TERMS`. It holds the terms, document, date, confirmations and the earlier values. No row is overwritten and there is no new table.
- In the same transaction the notice gets the ratio and issue price, and its EOD-implied factor is cleared.
- Each action also adds a decision row: `OWNER_TERMS_SAVED`, `OWNER_TERMS_UNDONE`, `RIGHTS_NO_OFFICIAL_PROOF` or `RIGHTS_REOPENED`.
- A saved notice that is fetched again is recognised by the terms it arrived with, so it is not stored twice.

## Result on a database copy

511 open rights notices, copy of 21 December 2026. "After saving" means the owner saves the terms the application already knows.

| Where the notices stand | NSE | BSE |
| --- | ---: | ---: |
| **Ready after saving** | **186** | 0 |
| Terms known, the owner confirms the company | 103 | 0 |
| The owner types the missing terms | 10 | 72 |
| No price on the ex-date, or none in the 7 days before it | 8 | 19 |
| The issue price is not below the market price, so nothing to adjust | 18 | 0 |
| Delisted or inactive symbol | 62 | 6 |
| Mixed or unsupported terms | 24 | 1 |
| Not matched to a local company | 2 | 0 |
| Total open | 413 | 98 |

Of the 186, 167 need no typing and 19 need the ratio confirmed. 185 are consistent with local records and 1 is verified. Step 1 found 165 consistent among its 250 notices: 150 of these are now Ready, 14 are on delisted or inactive symbols, and 1 has a symbol change that step 1 did not see.

Why 103 NSE notices wait for the owner (some have more than one reason):

| Reason | Notices |
| --- | ---: |
| The ISIN in the notice differs from the local instrument, or there is none to compare | 70 |
| More than one ISIN is on record for the symbol | 46 |
| The symbol changed on or after the ex-date | 20 |
| The ex-date price differs by more than 10% | 15 |
| Another security could own the notice | 7 |

Of the 72 BSE notices with prices, 3 are verified. The other 69 also need the company confirmed, 67 of them only because a BSE notice gives a security code and no ISIN.

**Screen and backend agree.** The known terms were saved on 356 notices, each was read as the application reads it, and approval was then tried. All 186 shown as Ready were approved with the factor shown. All 170 others were refused. The other 10 notices cannot be saved.

**Whole path.** Four notices went from hold to saved terms, approval, adjusted chart, revoke and undo:

| Notice | Company | Factor | Bars before the ex-date | Price jump on the ex-date, before and after |
| --- | --- | ---: | --- | --- |
| STALLION, NSE, 11 February 2026 | consistent | 1.1762 | 240 of 240 adjusted | −16.3% → −1.6% |
| STALLION, BSE, 11 February 2026 | confirmed in the trial | 1.1760 | 261 of 261 adjusted | −19.2% → −5.0% |
| SILGO, NSE, 5 January 2026 | consistent | 1.0635 | 1,247 of 1,247 adjusted | −4.5% → +1.6% |
| HERITGFOOD, NSE, 20 January 2023 | confirmed in the trial | 1.9719 | 6,417 of 6,417 adjusted | −50.2% → −1.9% |

Bars from the ex-date on and the raw price files did not change. After the revoke the chart was as before and the saved terms stayed on the notice: it returns to Ready, and only an explicit approval applies them again. Undo then restored every earlier value. The stored adjusted file was current after each approval. The BSE terms came from the NSE notice of the same event, as a stand-in for a document.

## What this showed

- **NSE prices for May 2025 are missing** in the copy: no NSE bar from 1 to 31 May 2025 for the seven symbols checked, including RELIANCE and TCS. Four rights notices wait for them (AVANTEL, M&MFIN, MAHLIFE, SEPC). Without rule 2 they would have received a factor based on the close of 30 April. **The actual database has the same gap:** on 24 December 2026 none of the eight symbols checked (RELIANCE, TCS, INFY, SBIN, AVANTEL, M&MFIN, MAHLIFE, SEPC) had an NSE bar in May 2025, while April has 19 and June 21. The owner has to download May 2025.
- **Open question for the owner:** rule 3 asks for a matching ISIN, and a BSE notice never states one. Accepting the BSE security code instead would spare the confirmation on 67 of the 69 BSE notices above. This would change the rule, so it was not done.
- Five of the 27 notices without a usable price have one within 7 days after the ex-date. Rule 5 asks for a price on the ex-date itself, so they stay on hold.

## Files

- Rules: `crates/eod-plugin-india-ca/src/rights_approval.rs` (new), `rights_demerger.rs`.
- Backend: `src-tauri-shell/src/database/corporate_action_imports/rights_approval.rs` and `rights_completion.rs` (new), `import_decision.rs`, `event_date_identity.rs`, `classification_refresh.rs`, `rights_demerger.rs`, `corporate_action_imports.rs`, and `src-tauri-shell/src/india_plugins/legacy_ca_commands.rs`.
- Interface: `src/plugins/india-ca/corporateActions/workspace/RightsCompletionPanel.tsx` and `rightsCompletion.ts` (new), the readiness and Details files beside them, `CorporateActionHostDialog.tsx`, `src/platform/`, `src/types/desktop.ts`.
- Tests beside each of them.

## Checks

Run by Claude on Windows, 24 December 2026:

| Check | Result |
| --- | --- |
| Rustfmt `--edition 2021 --check` on the changed Rust files | PASS |
| India plugin crate | 162 passed |
| Backend `corporate_action`, `adjusted_eod`, `instrument_mutations`, `india_plugins` | 713 passed, 0 failed, 21 ignored |
| Renderer typecheck | PASS |
| Renderer `src/plugins/india-ca` and `src/platform` | 748 passed, 1 skipped |
| Documentation references | FAIL on one older entry: `HANDOFF.md` names `tmp/fixtures/smooth-ui-qa-20261222/qa-report.md`, which is not in this worktree |

After the backend run, only the formatting of the Rust files changed. The rights tests were then built and run again: 26 passed. The full backend and renderer suites were not run. The form was looked at only as a static page, not in the application.

All 8 GitHub checks passed on the merged commit `e59008c2`. That second commit changed one text: a notice the form refuses no longer says "Open Details to complete this notice".

## Result in the application

Tested by Claude on 24 December 2026 in the application window, on the **actual database** `EOD DATABASE` and the owner's normal profile. The owner asked for this instead of a copy, and approved the approval test on SILGO.

- **Build:** `20261224.103248` from `main @ ef889c33`, finished 24 December 2026 10:41 IST. SHA-256 of `EOD Chart.exe`: `80B4DE81F38DED15ABD2142E9B9BCB25663D301CBC7F3BECBE83EF07A58E5A99`. The build before it is kept as `EOD Chart Portable OLD-20261224-103240`.
- **Evidence:** `E:\TA Projects\EOD Charting Platform\tmp\fixtures\rights-step3-app-test-20261224.103248\`: `screens`, `state` (the stored rows after each step), the file checksums, and `ACTUAL-before` (the database and the settings from before the test).

| # | Check | Result |
| --- | --- | --- |
| 1 | ADANIENT, NSE, 17 November 2025: face value 1 with its source, proposed price 1,800, not saved, not Ready | PASS |
| 2 | 3IINFOLTD, NSE, 26 September 2025: form filled with 2 for every 9, premium 7, face value 10; price 17; factor 0.947780 | PASS |
| 3 | Save terms: nothing approved, Ready without another Load & Validate | PASS |
| 3 | Details stays on the same notice | **FAIL** when the row was not clicked first, PASS when it was. Fixed on the branch, not built yet |
| 4 | Undo last save: back in Deferred, every stored value as before | PASS |
| 5 | STALLION, BSE, 11 February 2026: 19 for every 41 at 99, saved without a company reason: waits for the company, not Ready | PASS |
| 6 | The same notice with a company reason: Ready, earlier prices × 0.850311 | PASS |
| 7 | Text in a number field, the premium typed as the issue price, a missing document, a future date: a clear message each time, Save disabled | PASS |
| 8 | No official proof available on SHAREINDIA: found under No proof with its reason, back in Deferred after Reopen | PASS |
| 9 | SHAREINDIA of 28 February 2023 (rights with warrants): says it cannot be completed here, no form | PASS |
| 10 | SILGO, NSE, 5 January 2026: the confirmation shows the terms and factor 0.940298; after approval 1,247 earlier bars × 0.9403, 239 later bars unchanged | PASS |
| 11 | Revoke, then Undo last save: all 1,486 adjusted bars as before, the notice back on hold. After the revoke it returns to the list only with the next Load & Validate | PASS |
| 12 | After a restart the saved terms and the notice set aside were still there | PASS |
| | Raw `.eod` files of the tested symbols: the same SHA-256 before and after. None of the 34,133 raw files changed in size or time | PASS |
| | Form in the wide window and in the normal window | PASS |
| | Form in the narrow window: Details opens as a dialog, the form is complete and readable | PASS |
| | Form in a dark theme (Midnight Slate Pro) and in Classic Light | PASS |

**The fault.** Details opens on the first notice in the list when no row was clicked. After Save terms that notice moves to Ready, and Details was empty. With more notices in the list it would show the next one. The terms were saved correctly. Now a click in Details chooses the notice it shows (`CorporateActionClassicWorkspace.tsx`, `corporateActionClassicModel.ts`, with a test). It needs a new build before it can be called tested. Until then, click the row before completing a notice.

**What is left in the actual database.** No approval, terms or status changed: the test terms were undone, SHAREINDIA was reopened and the SILGO approval was revoked. The settings file is identical. These rows remain, only some of them marked as a test: 10 evidence rows, 14 decision rows, 1 revocation, 37 price-check runs with their results, and the note "Approval revoked" on the SILGO notice. The approval also saved the ISIN of SILGO for 5 January 2026 in the ISIN history, and the revoke does not remove it. The ISIN is correct.

**Times.** The first Load & Validate took 16 minutes 43 seconds because the rights rules version changed. The next two took 3 minutes 54 seconds and 4 minutes 48 seconds.

**Texts a non-developer would not understand, or that contradict each other.** All 12 were changed afterwards, see [clear texts for rights notices](2026-12-24_IST_RIGHTS_NOTICE_TEXTS.md):

1. A notice that is Ready still says "No theoretical ex-rights price is shown", "Also on hold for · missing cum price" and "Resolve event-date identity first" above "Can be approved".
2. An open notice shows "Verified EOD-implied rights adjustment factor ×1.056244" and "Indicative component impact × 0.94675", while the form gives 0.947780. Another line says that price movement is not a verified factor.
3. "Open Complete this notice" is shown when the button is called "Change the saved terms". The same notice says "Use Load & Validate" when only the company reason is missing.
4. "Open Details to complete this notice" is shown inside Details.
5. "Candidates only, not owners" repeats the same line many times. Fingerprints, rule names, scan numbers and "component" mean nothing to the owner.
6. With a wrong issue price the result still shows a factor and "This agrees", next to the errors.
7. For about a second after opening, a filled form says that the ratio and the price are missing.
8. After Save terms the confirmation can be out of view, because the panel does not scroll to it.
9. The revoke panel shows factor 1.063493 for an approval that was confirmed with 0.940298.
10. The revoke message does not say that the notice returns only after Load & Validate.
11. Making the window narrower than about 1,100 pixels closes an open form without a warning, and unsaved entries are lost.
12. Switching Adj on says "Splits & Bonuses", although rights are included.

## To check after a rebuild

1. Open an NSE rights notice under Deferred, for example 3IINFOLTD (26 September 2025). Choose Complete this notice, then Save terms. It moves to Ready with its factor. Nothing is approved.
2. Choose Undo last save. The notice returns to Deferred.
3. Open a BSE rights notice. Enter the ratio, the issue price, the document and its date, and confirm the company. It moves to Ready.
4. Choose No official proof available on another notice, find it under No proof, and reopen it.

- **Backup (in the worktree `.claude/worktrees/rights-step-3-complete-notice-7d7be5/backups`):** `pre_opencode_changes_20261224_014505_rights_step3_complete_notice`.
- **Evidence:** `E:\TA Projects\EOD Charting Platform\tmp\fixtures\rights-self-service-step1\`: `survey-step3.jsonl`, `agreement-step3.jsonl`, `trial-step3-stored.jsonl` and the test source `rights_copy_trial_tests_step3.rs`.
- **Recovery:** use Undo last save on notices with saved terms, then revert this change. The evidence and decision rows can stay; older versions ignore them.
