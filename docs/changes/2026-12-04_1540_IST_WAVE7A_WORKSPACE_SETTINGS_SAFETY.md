# Wave 7a: workspace and settings safety (4 December 2026, IST)

Branch `fix/wave7a-workspace-safety-20261205` from `main` `c879967`. Findings: AUD-E-01, AUD-E-06 (Medium). AUD-E-02 (autosave bound to a database, needs a Rust change and a database-switch desktop check) is left out of 7a by owner choice; Wave 7b covers AUD-E-03 and AUD-E-04.

## Changes

- AUD-E-01: `parsePersistedWorkspace` keeps only drawings and indicators (including per-scope drawings) that are objects with a text `id` and `kind`; the rest are dropped one by one and the tab is kept. `readPersistedWorkspace` stores the raw saved text under the settings key `workspace.chartLayout.v1.backup` (latest damaged copy only) when the layout cannot be read or is an unknown version, or when items were dropped, and leaves a one-time notice. `chartSnapshotHydrationService` shows it as a warning toast titled "Saved layout". The normal layout key and the version check are unchanged.
- AUD-E-06: after a scan, `ScannerWindow` re-reads the app settings right before saving and applies the alert triggers to the fresh alert rules and history (both save sites), so settings changed during the scan are not overwritten. No backend change.

Unchanged: save format, autosave timing, Fibonacci geometry, all `src/platform/*` call paths.

## Validation

| Check | Result |
|---|---|
| `npm.cmd run typecheck:renderer` | PASS |
| Focused `vitest run --dir src` on `src/features/workspace`, `src/components`, `chartRequestConsistency` | PASS, 34 files, 224 tests |
| `npx.cmd vitest run --dir src` (full) | PASS, 299 files passed, 1 skipped; 2,298 tests passed, 1 skipped; no `tmp/` paths in the log |
| Rust | Not changed; not run |

New tests: damaged drawings and indicators are dropped while the tab stays; an unreadable layout is backed up and warns once.

Gaps: no automated test for the scanner re-read (large component); desktop check of a damaged layout still to do on a test copy. Log: `tmp/fixtures/wave7a/vitest-full.log`.

Backup: `backups/pre_opencode_changes_20261204_151428_wave7a-workspace-safety` (script copies of 4 files; Git `HEAD` copies of `workspaceService.ts` and `chartSnapshotHydrationService.ts` added by hand).
