# Scanner: alert scan status and one signal scan instead of two — 23 December 2026 IST

Merged on `main @ 65d2063a` ([PR #340](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/340), 24 December 2026). Tested in the application on a database copy: all three Windows checks pass. Both problems were found in the Windows checks of the Scanner phases, at `main` `f2ac8820`.

## What changed

- **The alert scan result was not shown on the Alerts section.** The status line was hidden there, and the data warnings could be opened only from Results. Both are now under the "Run alert scan" button. The status wraps, so its end ("1 not checked: see the data warnings.") can be read. The warnings list is the same one as on Results.
- **One new listing made a signal scan run twice.** The native signal routes skip a symbol with fewer than 2 bars, and any skip rejected the whole native scan. Such a skip is now accepted, for custom signal rules and for the ready-made signals. The TypeScript scanner skips the same symbols. The symbol is still named in the data warnings, with the TypeScript wording.
- **Eleven NSE indices could not be read with adjusted prices.** Their names are longer than 32 characters, and a price file header keeps only the first 32. The adjusted reader compared that with the full name and refused a good file, so every native signal scan of the NSE Symbol List failed and ran again. It now compares the first 32 characters, as the bhavcopy index code already does. The full name still names the file, and the state row, exchange, scale and bar count are still checked. This was found in the application check below.
- **The second scan looked frozen.** When the TypeScript scanner runs in place of the native one, the status says so at once. Every progress line then starts with "Using the TypeScript scanner." and ends with the reason, on the Run, Daily and alert scans. Progress of a TypeScript scan on Run or Daily, and of a second alert scan, no longer replaces the cancellation message.

## When the full second scan still happens

A skip is accepted only when its text is exactly one of the three that Rust gives for fewer than 2 bars, the symbol was requested, it has no match, it is reported once, and all counts agree. Failed symbols, bad prices or dates, unknown texts and incomplete results still scan the full selection again in TypeScript.

## What did not change

Scan matches, scores, alert rules, price basis, saved settings, the scan cache and stored files. No dependency was added.

## Known limits

- The status line is shared by all sections, so the Alerts section also shows the last message of a Run or Daily scan.
- A scan with skipped symbols ends with "Native scan (incomplete)", as pattern scans already do.
- With raw prices a signal scan may still run twice. In the test copy, 42 raw NSE files have a price of zero or less, or dates out of order, in their last 800 bars. No adjusted NSE file has.
- In the normal window size, the status and an open warnings list leave little room for the two tables of the Alerts section.
- If a Rust text for fewer than 2 bars changes, the second scan comes back. A test compares the texts with the Rust source.

## Files

- `src/components/ScannerWindow.tsx`
- `src/features/scanner/nativeScannerRun.ts`
- `src-tauri-shell/src/database/adjusted_eod.rs`
- `src/plugins/scanner/__tests__/nativeCustomSignalRoute.test.ts`
- `src/plugins/scanner/__tests__/nativeSignalPresetPilot.test.ts`
- `src/components/__tests__/scannerAlertStatusAndRetry.test.ts` (new)

Backups, in this worktree's `backups`: `pre_opencode_changes_20261223_194642_scanner_alert_status_signal_rerun` and `pre_opencode_changes_20261223_204059_adjusted_long_symbol_names`.

## Checks

- `npm run typecheck:renderer`: PASS, run by the owner on Windows.
- Component, Scanner, signal and alert tests: PASS (123 files, 1,151 tests), run by the owner on Windows.
- `rustfmt --edition 2021 --check` on `adjusted_eod.rs`: PASS.
- Adjusted store and native scanner Rust tests: PASS (203 tests, 1 ignored), run by Claude on Windows.
- Application, portable build `20261223.201352` (before the long-name fix), on the database copy with a separate profile: alert scan status and warnings PASS; signal scan with adjusted prices FAIL (2 skipped, 11 failed, second scan of 2 minutes); the same scan with raw prices PASS (one scan of 19 seconds, 2 skipped, 0 failed). Progress and Cancel of the second scan PASS.
- Application, portable build `20261223.225407` (with the long-name fix), same copy and profile: signal scan with adjusted prices PASS. One native scan of 3,522 symbols in 23 seconds: 2 matches, 2 skipped (NSE:ADD and NSE:DASRA, named in the data warnings), 0 failed. The alert scan of the whole NSE Symbol List also ran natively and showed its full status and warnings.
- GitHub Actions on the pull request: all 8 checks PASS.
- Not run: the full test suite on the local Windows machine.
- The bar counts above were read from the test database copy, without changing it.

## Windows checks, on the database copy

1. Run an alert scan with one alert that cannot be checked. Expect the full result on the Alerts section, and the reason under "Data warnings".
2. Run Active Custom Signal Rules with "Close crosses above 50" on the NSE Symbol List: Max Symbols 5000, 800 bars, adjusted prices, latest bar. Expect one scan, with NSE:ADD and NSE:DASRA in the data warnings.
3. Repeat with raw prices. If it scans again in TypeScript, expect moving progress and a working Cancel.
