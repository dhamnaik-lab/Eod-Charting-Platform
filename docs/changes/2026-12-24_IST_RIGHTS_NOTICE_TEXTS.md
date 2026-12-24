# Clear texts for rights notices · 24 December 2026 IST

Details of a rights notice now gives one answer and one factor, and the form no longer shows false messages or loses entries. **No approval rule, factor or stored value changed.**

**Status:** merged on `main @ 03aa89eb` ([PR #350](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/350), 24 December 2026) and tested in the application, build `20261224.130120`: see [Result in the application](#result-in-the-application). The owner approved the wording on 24 December 2026. The 12 points come from the [test in the application](2026-12-24_IST_RIGHTS_COMPLETE_NOTICE.md#result-in-the-application).

## What changed

| No. | Before | Now |
| --- | --- | --- |
| 1 | A Ready notice also said "No theoretical ex-rights price is shown", "Also on hold for" and "Resolve event-date identity first" | These lines are gone once the notice is judged. "Can be approved" or "On hold" is the only answer |
| 2 | Two old factors from price movement beside the calculated one | Only the calculated factor. The old ones are under Technical details as "not used" |
| 3 | "Open Complete this notice" when the button is called "Change the saved terms" | The text names the button that is shown |
| 3 | "Use Load & Validate" when only the company reason is missing | Under Technical details |
| 4 | "Open Details to complete this notice", also inside Details | "Rights: official ratio and issue price still needed. Use Complete this notice in Details" |
| 5 | Repeated candidates, fingerprints, rule names and scan numbers | One closed section, **Technical details**. Each candidate appears once, as "Possible matches, not confirmed" |
| 6 | A factor and "This agrees" next to a wrong issue price | "The result appears when the issue price is correct." |
| 7 | A filled form said for about a second that its values were missing | The filled form is checked before it opens |
| 8 | The confirmation after Save terms could be out of view | Details scrolls to it |
| 9 | Revoke showed the stored divisor, 1.063493 | "earlier prices × 0.940298", as confirmed. Rights only |
| 10 | The revoke message did not say how the notice returns | "Choose Load & Validate to see it in the list again.", before and after the revoke, for every action type |
| 11 | A narrower window closed the form and lost the entries | The entries stay until they are saved, the form is closed, or the Corporate Actions window is closed. This includes the reason for "No official proof available" |
| 12 | Adj said "Splits & Bonuses" | "splits, bonuses, demergers and rights". Rights and dividends are named only when they are switched on |

Also corrected: with a missing ratio the form said that there were no saved prices around the ex-date. It now shows only that the ratio is missing.

## Good to know

- Technical details exists for rights notices only. Splits, bonuses, dividends and demergers keep their Details.
- The old factor note stays in the database. Only its place on the screen changed. For an approved rights notice the stored factor is still called "Indicative component impact", because an older approval can rest on it.
- Opening the form now asks the backend twice instead of once.
- The form recognises a wrong issue price, and Details the old factor notes, by the backend's messages. A test fails if those messages change.
- No rules version changed, so the first Load & Validate after the build does not check everything again because of this change.

## Files

- Details and form: `importDecision.tsx`, `RightsCompletionPanel.tsx`, `rightsCompletion.ts`, `guidedException.ts`, `GuidedExceptionPanel.tsx`, `CorporateActionRevokePanel.tsx` in `src/plugins/india-ca/corporateActions/workspace/`, `corporateActionLater.ts` in `legacy/`, `corporateActionValidation.ts`, and `src/plugins/india-ca/components/CorporateActionHostDialog.tsx`.
- Adj: `src/features/charts/adjustmentKinds.ts` (new), `src/components/Toolbar.tsx`, `src/store/chartStore.ts`.
- Backend wording: `crates/eod-plugin-india-ca/src/rights_approval.rs`.
- Tests beside them.

## Checks

Run by Claude on Windows, 24 December 2026:

| Check | Result |
| --- | --- |
| Rustfmt `--edition 2021 --check` on the two changed Rust files | PASS |
| India plugin crate, against the shared `target` | 162 passed |
| Renderer typecheck | PASS |
| Renderer `src/plugins/india-ca` and `src/platform` | 762 passed, 1 skipped |
| Renderer `src/components`, `src/store`, `src/features/charts`, `src/features/app` | 990 passed |
| Documentation references | FAIL on one older entry: `HANDOFF.md` names `tmp/fixtures/smooth-ui-qa-20261222/qa-report.md`, which is not in this worktree |
| Points 5, 6, 7, 8 and 11 in a browser, with the real components and invented data | PASS |

Not run: the backend tests in `src-tauri-shell`, because no file there changed, the full suites, and the application itself. The browser page was temporary and is deleted.

## Result in the application

Tested by Claude on 24 December 2026 in build `20261224.130120` from `main @ 03aa89eb`, on the **actual database** and the owner's normal profile, as the owner asked. SHA-256 of `EOD Chart.exe`: `7F58C5DF3D793D09EAE71372D4670D917D48FED3796C7E092BEEB9E947BE6F35`. Notice: 3IINFOLTD, NSE, 26 September 2025.

| Check | Result |
| --- | --- |
| The form opens after half a second with its values and without a false message | PASS |
| A typed entry stays when the window becomes narrower and wider again | PASS |
| With issue price 7 the form shows no factor and no "This agrees" | PASS |
| After Save terms the confirmation is visible, also after the price check | PASS |
| Details stays on the notice although its row was not clicked (the fault fixed in [PR #349](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/349)) | PASS |
| The Ready notice shows one factor, 0.947780, and no "on hold" text | PASS |
| Technical details is closed, holds the proof, and names each possible match once | PASS |
| After Undo last save the notice is back in Deferred, and the text names Complete this notice | PASS |
| The Adj text names splits, bonuses, demergers and rights | PASS |

Load & Validate took 4 minutes 41 seconds.

**What is left in the actual database.** Every stored value of the notice is as before, nothing was approved, and its raw and adjusted price files and the settings file are identical. Added by the test: 2 evidence rows, 2 decision rows and 3 price-check results.

**Not tested in the application:** the revoke texts, the text for a missing company reason, and the reason field of "No official proof available" in a narrower window. They are covered by the automated tests only.

**One text was still unclear and is corrected on the branch `claude/rights-notice-texts-app-test`, not built yet.** Before Complete this notice is chosen for the first time, Details said "3IINFOLTD is waiting for a check" and "Review again when: Official terms available". It now says "3IINFOLTD needs complete rights terms." and "Choose Complete this notice." (`guidedException.ts`, `corporateActionLater.ts`, with a test; typecheck PASS, 763 renderer tests passed). Notices that the form refuses, for example rights with warrants, keep the old text. Backup: `pre_opencode_changes_20261224_132401_rights_first_text`.

Evidence: `E:\TA Projects\EOD Charting Platform\tmp\fixtures\rights-notice-texts-app-test-20261224.130120\` (`screens`, `state`, `tools`) and the build log in `rights-notice-texts-build-20261224` beside it.

## To check after a rebuild

1. Open an NSE rights notice under Deferred, choose Complete this notice, and make the window narrower. The entries stay.
2. Choose Save terms. The confirmation is visible, and Details shows one factor and no "on hold" text.
3. Open Technical details. The proof is there.
4. Choose Undo last save.

- **Backups (in the worktree `.claude/worktrees/modest-clarke-958f76/backups`):** `pre_opencode_changes_20261224_121757_rights_notice_texts`, `pre_opencode_changes_20261224_122253_rights_notice_texts_added_scope`, `pre_opencode_changes_20261224_122654_rights_notice_texts_inventory` and `pre_opencode_changes_20261224_123451_rights_notice_texts_validation`.
- **Recovery:** revert the merge of PR #350. No stored data depends on it.
