# Scanner: alert scan status and one signal scan instead of two — 23 December 2026 IST

Branch `claude/scanner-alert-status-signal-rerun-47e06a`. In a pull request against `main`. Not merged, not tested in the application. Both problems were found in the Windows checks of the Scanner phases, at `main` `f2ac8820`.

## What changed

- **The alert scan result was not shown on the Alerts section.** The status line was hidden there, and the data warnings could be opened only from Results. Both are now under the "Run alert scan" button. The status wraps, so its end ("1 not checked: see the data warnings.") can be read. The warnings list is the same one as on Results.
- **One new listing made a signal scan run twice.** The native signal routes skip a symbol with fewer than 2 bars, and any skip rejected the whole native scan. Such a skip is now accepted, for custom signal rules and for the ready-made signals. The TypeScript scanner skips the same symbols. The symbol is still named in the data warnings, with the TypeScript wording.
- **The second scan looked frozen.** When the TypeScript scanner runs in place of the native one, the status says so at once. Every progress line then starts with "Using the TypeScript scanner." and ends with the reason, on the Run, Daily and alert scans. Progress of a TypeScript scan on Run or Daily, and of a second alert scan, no longer replaces the cancellation message.

## When the full second scan still happens

A skip is accepted only when its text is exactly one of the three that Rust gives for fewer than 2 bars, the symbol was requested, it has no match, it is reported once, and all counts agree. Failed symbols, bad prices or dates, unknown texts and incomplete results still scan the full selection again in TypeScript.

## What did not change

Scan matches, scores, alert rules, price basis, saved settings, the scan cache, stored files and Rust. No dependency was added.

## Known limits

- The status line is shared by all sections, so the Alerts section also shows the last message of a Run or Daily scan.
- A scan with skipped symbols ends with "Native scan (incomplete)", as pattern scans already do.
- With raw prices a signal scan may still run twice. In the test copy, 42 raw NSE files have a price of zero or less, or dates out of order, in their last 800 bars. No adjusted NSE file has.
- If a Rust text for fewer than 2 bars changes, the second scan comes back. A test compares the texts with the Rust source.

## Files

- `src/components/ScannerWindow.tsx`
- `src/features/scanner/nativeScannerRun.ts`
- `src/plugins/scanner/__tests__/nativeCustomSignalRoute.test.ts`
- `src/plugins/scanner/__tests__/nativeSignalPresetPilot.test.ts`
- `src/components/__tests__/scannerAlertStatusAndRetry.test.ts` (new)

Backup, in this worktree: `backups/pre_opencode_changes_20261223_194642_scanner_alert_status_signal_rerun`.

## Checks

- `npm run typecheck:renderer`: PASS, run by the owner on Windows.
- Component, Scanner, signal and alert tests: PASS (123 files, 1,151 tests), run by the owner on Windows.
- Not run: the full test suite, the application.
- The bar counts above were read from the test database copy, without changing it.

## Windows checks, on the database copy

1. Run an alert scan with one alert that cannot be checked. Expect the full result on the Alerts section, and the reason under "Data warnings".
2. Run Active Custom Signal Rules with "Close crosses above 50" on the NSE Symbol List: Max Symbols 5000, 800 bars, adjusted prices, latest bar. Expect one scan, with NSE:ADD and NSE:DASRA in the data warnings.
3. Repeat with raw prices. If it scans again in TypeScript, expect moving progress and a working Cancel.
