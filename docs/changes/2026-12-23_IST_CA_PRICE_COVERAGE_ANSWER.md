# Check price coverage no longer denies a bar that exists · 23 December 2026 IST

Fixes the one failure of the [second CA-08 acceptance run](2026-12-23_IST_CA_08_NATIVE_ACCEPTANCE_RESULT_RUN_2.md), step 12.3. The owner asked for this fix before accepting the build.

- **Cause:** the step read only verified quotations. While the identity is unverified there are none, so it said "No quotation before the ex-date was found" even when the title of the same row named a bar.
- **Fix:** when a side has no verified quotation, the step names the nearest local bar, the same one the title uses.

| Case | Text |
| --- | --- |
| Verified quotation | unchanged |
| Only a local bar | "Nearest local bar before the ex-date: 2026-12-10 (not a verified price)." |
| No local bar | "No local bar on or after the ex-date was found." |
| The read did not report local bars | "No verified quotation before the ex-date was found." |

- **File:** `src/plugins/india-ca/corporateActions/workspace/GuidedExceptionPanel.tsx`. Text only: no rule, status, stored record or backend code changed.
- **Checks:** the extended test fails on the old code and passes now. Corporate Actions renderer tests 622 passed; typecheck clean.
- **Not tested:** the rebuilt application.
- **After the rebuild:** press Check price coverage on AVENIQUE (#46943). It must name the bar of 10 December 2026.
- **Backups (in the worktree `.claude/worktrees/ca08-second-acceptance-6278e2/backups`):** `pre_opencode_changes_20261223_054710_ca_price_coverage_answer`, and `..._ca_price_coverage_docs` for the project state file.
- **Recovery:** revert this change. No stored record depends on it.
