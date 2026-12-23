# Scanner Phase 3, first part: honest results — 22 December 2026 IST

Branch `claude/scanner-phase3-results`, stacked on `claude/scanner-phase2-signals`, draft pull request. Not merged. Source: the Scanner audit at `68113195`, findings N-08, N-09, N-14, N-20, S-01, S-02, S-09, S-13, S-14, S-16 and S-21.

## What changed

- **N-08, old bars taken for today's.** The Daily Scan, Run and alert scan say how many scanned symbols have no bar for the latest session. The data warnings name them, up to 50 for each exchange, with each last bar date. The backend's `list_recently_traded_symbols` answer gained the list of symbols it left out.
- **N-09, Win %.** The rule is unchanged and now stands beside the number: a day that only touches the stop is not a loss, and stocks that are no longer listed are not counted.
- **N-14, skipped days.** When trading days passed without a scan, the data warnings name the crossings, matches and stage alerts that were not checked on them, once. The last checked session of each alert is kept in the profile under `pluginConfigurations["eod.alerts"]`.
- **N-20, warnings.** All of them are listed, with a Copy all button.
- **S-01, ranking.** Top Gainers, Top Losers and Volume Surge are listed largest first in Results. No row is dropped.
- **S-02, first symbols only.** A Run or alert scan on a long list says "the first 500 of 2,300 symbols, A to Z".
- **S-09, Min Score.** It now applies only to rows that have a score.
- **S-13, impossible prices.** The TypeScript scanner refuses a symbol with a high below its low, or a gap from a price of 0, and lists it as a warning. The native scanner already did.
- **S-14, limits.** Settings and the window share one default of 500 symbols and one minimum of 20 bars. The formula scanner keeps its own limit of 50 symbols.
- **S-16, 52-week text.** With fewer than 252 bars the reason names the bars that were compared, in both backends.
- **S-21, rule texts.** They no longer say that a pattern is not drawn on the chart.

## What did not change

The same bars give the same matches and scores, except that the TypeScript scanner no longer reports matches on impossible prices. Price basis, the pattern ruleset version, the scan cache, stored files and the database schema are unchanged. No dependency was added.

## Known limits

- Skipped days are named only for an exchange that has a session list in the database, such as NSE and BSE from bhavcopy imports. Elsewhere a weekend could look like a skipped day, so nothing is said.
- Skipped days are named, not checked. To check one, set To date to it and run the alert scan.
- The first scan after this update only records the date, so it cannot name earlier days.

## Checks run in the Linux cloud workspace

- `npm run typecheck:renderer`: PASS.
- Full `npm test` run, in two halves: PASS.
- `cargo test --lib -- native_scanner symbol_search`: PASS (187 tests).
- `rustfmt --check` on both changed Rust files: PASS.
- Not run: the Windows app, a portable build, the actual database.

## Windows checks

1. Run a Daily Scan on the whole exchange. Compare the count of symbols without the latest bar with one symbol you know is suspended. Note whether the scan feels slower to start or end.
2. Scan Top Gainers on a watchlist and check that the largest gain is first.
3. Scan with an alert on, skip a trading day, import both days and scan again. Expect one warning that names the skipped days.
