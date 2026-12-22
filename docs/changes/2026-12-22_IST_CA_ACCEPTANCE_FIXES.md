# Fixes after CA-08 native acceptance · 22 December 2026 IST

Fixes for three problems found in the [native acceptance result](2026-12-22_IST_CA_08_NATIVE_ACCEPTANCE_RESULT.md) of build `20261222.190258`: Adjusted Sync, the false "More than one security" result, and waiting notices that do not say which quotation is missing.

## 1. One blocked instrument no longer stops Adjusted Sync

- **Cause:** the instrument list was read with an early return on the first identity error. TIL (security code 505196) raises one, so Sync and the status check failed for the whole database.
- **Fix:** an instrument whose identity needs review is reported as `BLOCKED` with its reason, counted as stale or missing, and the rest continue. Any adjusted file it already has is kept and never pruned. Any other error, such as a locked database, still stops the run.
- Check price coverage now reports such an instrument as `BLOCKED` instead of failing.
- File: `src-tauri-shell/src/database/adjusted_eod.rs`.

## 2. A numeric BSE code is no longer a rival to its own symbol

- **Cause:** BSE notices and older instrument rows store the six-digit security code in the symbol field. The identity rules treated that as a second symbol. Names joined by an official rename were also counted as rivals.
- **Fix, rule version `CA_EVENT_DATE_IDENTITY_V2`:**
  - A BSE record whose symbol is its own security code names the code only.
  - Names joined by dated official renames count once. Another name in the chain that carries a different ISIN still counts as a rival.
  - One code with both ordinary and partly paid ISINs stays ambiguous, so TIL still stops and still offers its disputed dates.
- **Wording:** a price history with unproven bars said it "belongs to another security" and was presented as two price histories. It now says the history is not proven for those dates. The status codes and rules are unchanged.
- Files: `crates/eod-plugin-india-ca/src/event_date_identity.rs`, `event_price_window.rs`, `workspace/importDecision.tsx`, `workspace/guidedException.ts`, `src/types/desktop.ts`.

## 3. A waiting notice names the date needed and the nearest bars

- The price window now also returns `observedCoverage`: the nearest local bar on each side of the ex-date in the histories examined, and which side is missing. It is an observation, never proof of ownership and never a verified price.
- Details uses it when the saved check found no price data. AVENIQUE reads: "AVENIQUE needs a quotation on or after 11 December 2026. The latest bar before it is 10 December 2026."
- Before Retry verification, or after a load that reused the saved check, it names the ex-date and says how to see the missing side.

## What changes for the owner

- **The first Load & Validate after the rebuild checks everything once** (about 13 to 15 minutes on this PC). Saved checks record the identity rule version, and that version changed.
- Identity fingerprints differ from those recorded under V1.
- Most of these BSE notices now read "Event identity unresolved", because no dated official record covers their ex-date. No approval rule changed: identity results still gate nothing.
- BSE CHOICEIN and SOBME now read as verified, from the BSE master captured on 18 December 2026. Their earlier bars are still not proven for their own dates.

## Evidence

Real-data checks used a copy of the owner's database taken before the acceptance run, with temporary tests that have been removed. They ran in an unoptimized test build, so the times are not application times.

| Check | Result |
| --- | --- |
| Full Sync on the copy, first run | 28,588 instruments: 28,520 written, 67 empty, 1 blocked (BSE TIL), 0 failed |
| Second run, nothing changed | 0 written, 28,520 fresh |
| Raw files on the copy after both runs | 34,128 files, identical to the baseline |
| Size of the adjusted store | 2.3 GB |
| Identity of 500 pending BSE notices | 1 ambiguous (TIL) |
| Identity of 500 pending NSE notices | 5 ambiguous; those listed have names that no official rename joins, or a changed ISIN under another name |
| India plugin crate | 149 passed |
| Backend library | 1,907 passed, 7 failed, 42 ignored |
| Backend `corporate_action_imports::` and `adjusted_eod` | 632 and 24 passed, 0 failed |
| Renderer `src/plugins/india-ca` and `src/components` | 622 and 458 passed; typecheck clean |
| Rustfmt on the changed files | PASS |

The 7 backend failures are outside the changed code:

- Six `security_admission` tests report "The system cannot find the path specified". They write under the checkout's own `tmp` folder. This worktree's path is 60 characters longer than the main folder's, and the longest path they made is 267 characters, over the usual Windows limit of 260. They were not run from the main folder.
- `intraday_bar_store::symbols_and_months_are_found_from_the_folders` creates a folder named `CON`, which Windows reserves. The test came with PR 276.

Cargo ran directly from the worktree with `--target-dir` set to the shared project `target`, because the shared wrapper accepts only the main project folder.

## Not done

- Rights wording that is misread (ALOKTEXT #16223, CENTRLROAD #32772), repeated candidate lines in Details, and no Retry verification on Ready or approved notices.
- The time a full check takes.
- The rebuilt application has not been tested. Sections 5 to 13 of the CA-08 plan must be repeated on it, including the parts of section 8 that could not run.

## Recovery

Revert this change. No stored record depends on it. The next Load & Validate then checks everything once more.
