# Scanner Phase 1: alerts you can trust — 22 December 2026 IST

Branch `claude/scanner-phase1-alerts`, draft pull request against `main`. Not merged. Source: the Scanner audit at `68113195`, findings N-01, N-02, N-03 and the text of N-04.

## What changed

- **N-01, line alerts read the wrong price.** An alert on a trendline or ray that starts before the look-back was placed by its old bar number and could read a price far from the line. Both backends now use only the bar with the saved date. Lines older than the look-back are checked separately on up to 5,000 bars of their own symbol, on the same prices, date and database. A line that still cannot be placed is listed as "not checked", with the reason. Rules saved without dates keep the old behaviour. When only one end has a date, the other keeps its distance in bars from it. New alerts on a line drawn past the last bar save the point where that line meets the last bar.
- **N-02, an open window undid newer changes.** Alert Manager, Application Settings and the Alerts section of Chart Settings wrote back the whole copy they loaded when they opened. They now read the saved settings again and apply only what was changed there, one save at a time. Alert Manager and Chart Settings also follow changes made elsewhere while open.
- **N-03, "Run alert scan" skipped alerts on other symbols.** An alert for one symbol is now checked on that symbol whatever is chosen in the window. Rules for any scanned symbol still use only the chosen symbols. The status says how many enabled alerts were checked, and each one that was not is listed under the data warnings.
- **N-04, text only.** The pattern stage help says that Retest, Target Reached and Failed need Search Mode "Historical matches" on the Run tab.

## Also on this branch: an older fault behind a rare Windows check failure (23 December)

This is not part of the alert work. The Windows check on this pull request failed in `er2c2_t13_adapter_error_is_private_and_public_i4_remains_identical`, and a related NSE identity test failed the same way on 10 December. The NSE symbol-change file was copied to a temp file named only from the clock and the process, then read back. Windows time moves in steps of 100 ns, so two reads at once could share the file, and one could get the other's rows or none. The rows are now parsed in memory, like the other NSE files. Their parsing rules are the same; an error now names the real source, not the temp file. The new test `simultaneous_symbol_change_reads_return_their_own_rows` failed on the old code with the Windows clock step imitated (13 wrong reads of 4,000) and passes now. The whole Rust suite then passed on Linux (1,882 library and 9 app tests), except `resolves_standard_archive_paths`, which needs Windows paths.

## What did not change

Scanner matches, scores, price basis, the pattern ruleset version, the scan cache, saved rules, trigger history, raw `.eod` files, `eod_adjusted`, the database schema, intraday and plugins. No dependency was added.

## Known limits

- An alert already saved from a weekly or monthly chart, with one end past the last bar, still counts that end in chart bars, not daily bars. Moving the line once saves it correctly.
- Alert scans run by the Run tab and the Daily Scan still cover only the symbols of that scan.

## Checks run in the Linux cloud workspace

- `npm run typecheck:renderer`: PASS.
- Full `npm test` run, in two halves: PASS (436 files, 3,538 tests, 1 skipped).
- `cargo test --lib native_scanner`: PASS (173 tests), including the shared line alert cases that the TypeScript tests also run.
- `rustfmt --check` on `bar_alerts.rs`: PASS.
- Not run: the Windows app, a portable build, the actual database.

## Windows checks

1. Draw a trendline that starts more than 800 bars back, add an alert, set the look-back to 800 and run the alert scan. Expect it to fire only when price crosses the drawn line.
2. Keep symbol A on the chart, with an alert on symbol B. Run the alert scan with "Active chart". Expect the status to include B.
3. Open Alert Manager, add an alert from the chart, then change another rule in Alert Manager. Expect both to remain.
4. Open Application Settings, run a scan that triggers an alert, then press Save. Expect the trigger to stay in the alert history.
