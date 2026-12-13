# Antigravity 4 Neon handoff for the JOJO duplicate scan

Work in `E:\TA Projects\EOD Charting Platform` using PowerShell. Complete the investigation, patch, focused checks, and isolated acceptance fixture in one pass. Stop at the owner’s manual portable rebuild.

Read the applicable `AGENTS.md`, `.entire/agent-guide.md`, and the top remaining-work and JOJO sections of `HANDOFF.md`. Confirm the root and inspect Git status. The working tree already contains unrelated edits. Preserve them and the linked worktrees. Use the repository’s scoped backup script before editing. Keep Git history and the index as found.

## Reproduce and fix

- BSE JOJO security code `531910` had a ₹5-to-₹1 split effective 11 December 2026. Both official announcement rows omitted the ISIN. The catalog changed from `INE312M01024` to `INE312M01032`. Approved import #46946 already links to the sole canonical action #16427. Pending #46968 carries separate source evidence #90705.
- Targeted validation run #1221, result #412011, combined both ×5 import factors into ×25 and returned Review. The observed close-to-close factor was ×4.9983. Reconciliation reports `PRICE_REVIEW_REQUIRED` and identifies #16427 as the sole candidate. The previous BSE deduplication fix already prevents new repeats in the tested single-prior-import case.
- Read `tmp/fixtures/JOJO-Targeted-Validation-20261213-160642/native-result.json` and `tmp/fixtures/JOJO-Reconciliation-20261213-154754/preview.json`. Start in `src-tauri-shell/src/database/corporate_action_imports.rs`, especially `run_official_candidate_scan` and `find_existing_corporate_action`. Follow the same-date component calculation, reconciliation and approval recheck only where needed.
- Reproduce the two-import case with an in-memory or isolated fixture. Treat this pair as a single ×5 component only when stable official BSE identity, exact dates and normalized terms, source evidence and a unique consistent canonical link establish the duplicate. Preserve genuine compound events and existing review behavior for ambiguity, conflicting explicit source ISINs and different dates or terms. Check that scan freshness and writer rechecks use consistent component evidence. A price move alone cannot prove identity or authorize a split.
- Inspect and test whether the existing writer can safely link the fixture duplicate to the same canonical action with zero new adjustments and preserved evidence. Use fixture-only test state for that check. If the supported path cannot guarantee those conditions, report the gap. Keep explicit approval and raw EOD integrity safeguards.

## Boundaries and deliverables

- Use offline fixtures and retained evidence. Keep the actual EOD DATABASE outside the work. Leave live imports #46968 and #46946, action #16427 and evidence #90705 as found. Live fetch, validation, approval, repair, revocation, policy changes, release builds and packaging are outside this batch. BSE entitlement, dividend eligibility and broader Phase 4 acceptance are separate.
- Run the smallest focused offline tests serially via `scripts/Invoke-EOD-SharedCargo.ps1`, Preview then Run, and canonical `rustfmt --edition 2021 --check` for changed Rust files. Cover the JOJO replay, a genuine compound event, conflicting or ambiguous evidence, stale scans and the existing-link safety boundary. Use the docs validation profile for documentation and scoped whitespace checks.
- Retain the isolated native fixture or its reproducible setup under `tmp/fixtures/`. Give the exact post-rebuild checks for a single ×5 component, consistent stored readback, preserved evidence, and zero new adjustments. Update `HANDOFF.md` and `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md` with the files, backup, checks and resume point.
- Return one concise handoff with the root cause, changed paths, test results, fixture path and any blocker. The next checkpoint is the owner’s portable rebuild. Any live JOJO disposition requires separate authorization.
