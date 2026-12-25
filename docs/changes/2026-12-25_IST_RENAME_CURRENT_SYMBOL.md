# The current symbol comes from the newest rename · 25 December 2026 IST

**Status:** merged on `main @ 9f385c9d` ([PR #375](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/375), 25 December 2026). Not tested in the application; the owner does the two checks below later. The owner approved this repair on 25 December 2026. The actual database was only read; no stored row is changed by this repair itself.

## The faults

1. **Saving a rename ignored the dates.** Every saved change set the current symbol of all rows of the company to its own new symbol. An older rename that was saved after a newer one therefore brought the old symbol back. This is how the history of CARYSIL came to name ACRYSIL on 9 June 2026.
2. **Symbols used again were mixed.** Rows were matched by the symbol alone. NSE `DTIL` belonged to Dhunseri Ventures (`DVL` today) until 2010 and belongs to a tea company now. A Name Change for `DTIL` without an ISIN took the ISIN of `DVL` and marked its three renames as `DTIL`.
3. **The Manual Actions form sent hidden fields.** Name Change also sent Old Symbol and New Symbol. New Symbol starts with the symbol of the open chart, so the change could be saved on another company and overwrite its ISIN and name.

## The rule now

New module [rename_chain.rs](../../src-tauri-shell/src/database/rename_chain.rs), used by [instrument_mutations.rs](../../src-tauri-shell/src/database/instrument_mutations.rs) for every manual and official identity change:

- Two renames belong together when the new symbol of the first is the old symbol of the second, the second is dated later, and no other rename of that symbol lies between them. The current symbol is the end of this chain.
- Where the history misses a rename, the ISIN joins its parts and the latest part names the present symbol. Example: `WABCOINDIA` to `ZFCVINDIA`. If no symbol of the renames is in use, but exactly one other symbol with this ISIN is, that one is the present symbol.
- A name change never changes a symbol. Under a former symbol that nobody uses now, it is kept with the present symbol of the company.
- BSE settlement symbols (`#`) stay apart from the normal ones.
- An older change that is saved late does not overwrite the present name or ISIN, and does not make an old symbol active.
- Each save corrects the current symbol of all rows of that one company. Rows of other companies are not touched.

**A repeated symbol change is refused,** also with another date or as Symbol + Name Change: "The symbol change from ACRYSIL to CARYSIL already exists, dated 2022-11-18." A second link between the same symbols makes the chart reader stop with "Ambiguous chart predecessor history". The official import counts such a row as a duplicate.

## The form

[manualCorporateActionInput.ts](../../src/plugins/india-ca/corporateActions/manualCorporateActionInput.ts) sends only the fields that the chosen action shows:

| Action | No longer sent |
| --- | --- |
| Name Change | Old Symbol, New Symbol |
| Symbol Change | Old Name, New Name |
| Dividend | Ratio |
| Split, Bonus | Amount |

Current must be filled in, unless the action shows New Symbol and it is filled in. The factors do not change: the backend never used the hidden ratio or amount for them.

## Trial on the saved history

The new code saved all 1,408 NSE rows again, in memory, from a copy of the two tables. The actual database was opened read-only.

| | |
| --- | --- |
| Saving orders tried | 5: the saved order and 4 mixed ones |
| Rows whose current symbol depends on the order | **0** |
| Rows refused, in every order | 6: four repeated renames, and two repeats of `GBNOV23` |
| Rows that name a newer symbol than the stored one | 75, with the three of CARYSIL |
| Rows that would leave a symbol in use | 0 |

The 75 stored rows are not changed by the repair. They change only when something new is saved for their company.

## Checks

| Check | Result |
| --- | --- |
| `rustfmt --edition 2021 --check` | PASS |
| 9 new backend tests: older rename saved late, all 24 orders of four changes, the June 2026 CARYSIL sequence, `DTIL` and `DVL`, BSE settlement symbols, a missing rename, a former symbol, a repeated rename, and correction of wrong rows | PASS |
| Backend tests outside the intraday and live modules | 1,925 passed, 0 failed |
| Intraday and live modules, run before the last refinement of the ISIN rule, which they do not use | passed, except the known `CON` folder test on Windows |
| Renderer typecheck | PASS |
| Renderer tests of the India plugin, 5 of them new | 680 passed |
| All 8 GitHub checks of the pull request, with the whole backend suite on Windows and the whole renderer suite | PASS |

Cargo ran from the worktree with `--target-dir` set to the shared project `target`, with the owner's word, because the shared wrapper accepts only the main project folder.

- **Backup (in the worktree `.claude/worktrees/modest-clarke-958f76/backups`):** `pre_opencode_changes_20261225_155710_rename_writer_repair`. Recovery: revert the change.

## Not changed

- The three wrong rows of CARYSIL. Their correction is a separate decision of the owner. After this repair, any new name or symbol change saved for CARYSIL also corrects them.
- Raw `.eod` files, dividend rules and the BSE hold.
- `GBNOV23` to `SBNOV23` to `SGBNOV23`: both renames have the same date, so their order is not known. The chart reader also needs increasing dates.

## To know

- Once a new change is saved for a company with several renames, its oldest rows name the present symbol too. If they carry an older ISIN, the rights check sees two ISINs for that symbol and keeps the notice waiting instead of making it Ready.
- When a company takes a symbol that another one left without a saved rename, the chart reader still reports an ambiguous history if both renames lead into that symbol. No such case is in the database.

## Checks in the application, after a rebuild

1. Manual Actions > Name Change: Old Symbol and New Symbol are not shown, and OK stays grey while Current is empty.
2. Symbol Change for a rename that is already saved is refused with its date.
