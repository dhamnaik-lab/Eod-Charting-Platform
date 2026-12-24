# Scanner: a Warnings section of its own — 23 December 2026 IST

Merged on `main @ 0cfdf29e` ([PR #345](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/345), 24 December 2026), from branch `claude/scanner-warnings-tab`. Tested in the application, see [Result](#result-in-the-application). The owner asked for it after an alert scan listed 69 warnings, of which one mattered.

## What changed

- **New section "Warnings"** in the Scanner, below Alerts. "Needs attention" is always open: alerts that were not checked, symbols that could not be read, refused signal rules and every text the app does not recognize. "For information" is closed: symbols with too few bars, symbols without the latest bar, and symbols on daily bars built from intraday data, each as one line with the names inside.
- **Results and Alerts** no longer hold the list. A button "⚠ 1" stays only when something needs attention, and opens the new section. The number beside "Warnings" also counts only those.
- **"(incomplete)"** is no longer said of a native scan whose only skipped symbols have too few bars. Failures and other skips still say it.

## What did not change

Matches, scores, alerts, the warnings themselves, "Copy all" (it copies every warning), the scan cache, stored files and Rust. No dependency was added. The last open section was already saved; it can now also be "warnings".

## Known limit

Warnings are plain text and are grouped by their text. A changed or new text goes to "Needs attention", so nothing is hidden. Tests compare the texts with their sources.

## Files

- `src/features/scanner/scanWarnings.ts` and `src/components/ScannerWarningsSection.tsx` (new)
- `src/components/ScannerWindow.tsx`, `src/features/scanner/scannerWorkspace.ts`, `src/features/scanner/nativeScannerRun.ts`
- Their tests. Two tests that expected "(incomplete)" for too few bars, and those that expected the list on Results, state the new behaviour.

Backup, in the worktree `scanner-alert-status-signal-rerun-47e06a`: `backups/pre_opencode_changes_20261223_231531_scanner_warnings_tab`.

## Checks

- Renderer typecheck: PASS.
- Component, Scanner, signal and alert tests: PASS (125 files, 1,158 tests).
- Not run: the full test suite.
- After `main` was merged into the branch: typecheck PASS, and the same groups of tests PASS (128 files, 1,177 tests).

## Windows checks, on the database copy

1. Run an alert scan on the NSE Symbol List with an enabled pattern stage alert. Expect "⚠ 1" on Alerts; it opens Warnings, with that alert under "Needs attention" and the short symbols in one closed line.
2. Run Active Custom Signal Rules on the NSE Symbol List. Expect no button on Results, "Native scan:" without "(incomplete)", and NSE:ADD and NSE:DASRA under "For information".

## Result in the application

Run by Claude on 24 December 2026 in build `20261224.150348` from commit `5a4b5394`, on the actual database and the owner's normal profile, as the owner asked.

1. PASS. The alert scan covered 3,522 symbols. "⚠ 1" opened Warnings with the pattern stage alert under "Needs attention", and 66 symbols with too few bars in one closed line.
2. PASS. The signal scan covered 3,522 symbols with 2 matches, no button on Results and no "(incomplete)". NSE:ADD and NSE:DASRA were under "For information".

The alert scan added 48 entries to the alert history.
