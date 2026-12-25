# Scanner: candle patterns on 5 and 15 minute bars — 25 December 2026 IST

On the branch `claude/scanner-intraday-candles`, from `main @ 93a2748d`, in [PR #366](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/366), merged on `main @ 7fb1d150`, 25 December 2026. Part 7c, step 1, of the [plan](../plans/2026-12-24_IST_SCANNER_REMAINING_WORK_PLAN.md); the owner approved the design on 25 December 2026. Rust and TypeScript. Not tested in the application.

## What it does

The Intraday section of the Scanner can look for the 44 candle patterns, next to its nine rules. They work in a stored scan, in a live scan and for alerts.

- They lie in a closed group below the other rules, "Candles: 3 of 44 chosen". All start switched off, also for alerts.
- Four of them say "matches very often": white and black spinning top, long lower and long upper shadow.
- A match shows the name of the pattern. It has no level, so that column shows a dash.

## How it decides

- **The same candles as the chart.** The patterns are the ones of the chart and of the daily Scanner (`candlestick_patterns.rs`). There is no second set.
- **Bars before the day.** A pattern needs the usual size of a body (14 bars) and the trend (50 bars). A scan with a candle therefore reads 300 bars before the day. The first bar of a day is compared with the last bar of the day before, so a gap at the open can give a match.
- **After a split or bonus** bars from before that date are not used, because intraday prices are not adjusted. The chart does use them, so it can show a mark there that the scan leaves out.
- **Few stored bars.** A bar needs 14 bars before it. A symbol where the first bars of the day do not have them is named in the notes. With fewer than 50 bars before it, the trend comes from the last five bars, as on the chart.
- **Closed bars only**, and a later bar never changes the answer for an earlier one.
- **A limit of 50,000 matches.** A stored scan keeps the newest ones and says how many were left out. A live scan stops with the reason, because it compares whole reports. The limit counts for every rule.

## What real bars showed

The rules of the chart were run on the stored bars of BAJAJ-AUTO, BANKNIFTY, NIFTY and BTCUSD, 22 to 60 days each.

| Question | Answer |
| --- | --- |
| How often do all 44 match? | About 70 times a day for one NSE symbol on 5m, 25 times on 15m |
| Which match most? | The four marked ones, about 70 percent of the matches on 5m |
| What if only the day itself is read? | 1,540 matches wrong or missing in 60 days of one symbol on 5m |
| How many bars before the day are enough? | With 200 there was no difference to the chart. 300 are read |

## What did not change

The nine intraday rules and their matches, the daily Scanner, charts, imports, the live feed's saving, database tables and saved settings. An older version of the app ignores saved candles. No dependency was added. No market is named in the new code.

## Known limits

- The chart still draws no mark on the bar of a match. The indicator "Candlestick patterns" shows the same candles there.
- A replay under a new exchange name has no earlier days. On 15m bars its first 14 bars are then not judged, of 25 in a session of 09:15 to 15:30.
- The chart holds all bars, the scan the last 31 days. A symbol with fewer than 50 bars in that time can get another trend than on the chart.
- Many chosen candles on many symbols give long lists.
- Signals (steps 2 and 3 of part 7c) are not built.

## Files

- New: `src-tauri-shell/src/database/intraday_scan_candles.rs`, `src/components/IntradayRuleChoice.tsx`.
- Changed in `src-tauri-shell/src/`: `database.rs` (one line), `database/intraday_scan.rs`, `database/live_scan.rs` and their tests.
- Changed in `src/`: `features/scanner/intradayScan.ts`, `features/alerts/intradayAlerts.ts`, `components/ScannerIntradaySection.tsx`, `components/IntradayAlertsPanel.tsx`, `components/scannerIntradayStyles.ts`, `types/desktop.ts` and four test files.

Backups, in the worktree `.claude/worktrees/scanner-target-symbols-ui-1648bc/backups`: `pre_opencode_changes_20261225_101506_scanner_intraday_candles` and `pre_opencode_changes_20261225_102206_scanner_intraday_candles_docs`. Recovery: revert the change; no stored data depends on it.

## Checks, on Windows, with made-up data

- PASS: 31 focused Rust tests of the intraday and live scan, 6 of them new. The new ones:
  - A scan finds exactly the candles that a chart with all bars marks on that day, on 5m and 15m.
  - Candles change nothing for the nine rules, and a scan as of an earlier time gives the same matches up to then, also for a symbol that starts on that day.
  - A gap over night is a match, a split on that day is not, and the note names the date.
  - Bars of an earlier month that are out of date stop only the candles.
  - A live scan of a day, fed in parts, ends with the matches of a scan of the stored day, with all candles chosen.
  - Too many matches: the oldest are left out and counted; a live scan ends with the reason.
- PASS: `rustfmt --check` of the changed Rust files.
- PASS: renderer typecheck, and the whole renderer suite (4,272 tests pass, 1 skipped, 6 of them new).
- Speed, 500 made-up symbols with five days each, 4 workers, in an unoptimized test build: 14.0 seconds with the nine rules, and 14.0 seconds with all 44 candles added. A release build was not measured. All rules together gave 51,257 matches there, so the limit of 50,000 was reached.
- The layout was looked at in a browser, with made-up results.
- Cargo ran directly from the worktree against the shared `target`.
- Not run: the application, a broker feed, the full Rust test suite, a release build.

## Windows checks

In a build with this change, on the intraday test database:

1. Scanner > Intraday > Stored, 5m. Open Candles, choose Engulfing, Bullish and Bearish, and scan. Expect matches with these names, and Show opens the chart on that bar.
2. On that chart add the indicator "Candlestick patterns" with the same two patterns. Expect a mark on the bar of the match, and the same marks as matches on that day.
3. Live, with a replay at 10× speed: expect new candle matches with the saves. Under Alerts choose one candle and expect an alert for it.
4. Close the app and open it again. Expect the chosen candles to be still chosen.
