# Scanner Phase 2: signals and run control — 22 December 2026 IST

Branch `claude/scanner-phase2-signals`, stacked on `claude/scanner-phase1-alerts`, draft pull request. Not merged. Source: the Scanner audit at `68113195`, findings S-04, S-05, S-06, N-07, N-18 and N-23.

## What changed

- **S-04, a missing indicator became the closing price.** A custom signal rule on an indicator that is not available now gives no match, on the chart and in scans. The Scanner sets such a rule aside, scans the others, and names the rule and the indicator under the data warnings.
- **S-05, closing the Scanner lost the scan.** A running scan now goes on after the window is closed. A message appears when it ends, and the results are there when the Scanner is opened again. Cancel works after reopening. Switching the database still stops a scan and discards its results.
- **S-06, the alert scan ignored custom signal rules.** "Run alert scan" now uses the same rules as the Daily Scan and the Run tab.
- **N-07, repeated alerts after 500 matches.** All alerts of the scan just saved and of the two latest dates are remembered, so scanning again repeats none. Older ones are still limited to 500 for each rule.
- **N-18, "once" on any scanned symbol.** The text now says "One scan, all its matches". The behaviour is the same: every match of the first scan that finds one, then the rule switches off.
- **N-23, custom signal rules were lost when the app closed.** They are saved in the profile, under `pluginConfigurations["eod.signals"]`, and restored at start.

## What did not change

The ready-made signals, chart patterns, scores, price basis, the scan cache, stored files, the database schema and the native signal request. No dependency was added.

The audit suggested a separate run controller. Keeping the closed Scanner loaded while a scan runs gives the same result without moving the run code, so that is what this phase does.

## Known limits

- The Scanner calculates only EMA 20, SMA 50, SMA 200 and RSI 14, through the ready-made signals. A rule that uses an indicator added to a chart is refused, even an EMA 20. The rule builder in a later phase is the place to add these.
- A custom signal rule needs its own chart indicator to draw on a chart, as before.

## Checks run in the Linux cloud workspace

- `npm run typecheck:renderer`: PASS.
- Full `npm test` run, in two halves: PASS.
- `cargo test --lib native_scanner`: PASS (173 tests). No Rust source changed; one shared signal case has new input.
- Closing the window during a scan is covered here only by a check of the source text. It needs the first Windows check below.
- Not run: the Windows app, a portable build, the actual database.

## Windows checks

1. Start a Daily Scan on a whole exchange, close the Scanner, wait for the message, and open the Scanner. Expect the results. Repeat, open it again during the scan and press Cancel.
2. Add a signal rule "Close crosses above 50", press Save & Apply, close the app and open it again. Expect the rule under Signals.
3. Add EMA 9 to a chart, add a rule "EMA 9 crosses above 100", and scan with Active Custom Signal Rules. Expect a warning that names EMA 9 and no match from that rule.
