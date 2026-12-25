# Scanner: ready-made signals and free time frames for intraday bars — 25 December 2026 IST

On the branch `claude/scanner-intraday-signals-timeframes`, from `main @ 7fb1d150`, in [PR #369](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/369), merged on `main @ 929c2ad3`, 25 December 2026. Part 7c, step 2, of the [plan](../plans/2026-12-24_IST_SCANNER_REMAINING_WORK_PLAN.md), and time frames of the user's choice; the owner approved both on 25 December 2026. Rust and TypeScript. Not tested in the application.

## What it does

**Time frame.** The Intraday section of the Scanner is no longer fixed to 5 and 15 minutes. It offers the minutes and hours of the chart's menu (1m, 2m, 3m, 5m, 10m, 15m, 30m, 45m, 1h, 2h, 3h, 4h). "Other..." opens a field for any number of minutes from 1 to 240. This holds for stored scans, live scans, alerts and Show. The start value stays 5m.

**Signals.** A second closed group, "Signals: 0 of 4 chosen", holds the four ready-made signals of the Daily Scan. All start switched off, also for alerts.

| Signal | A bar matches when | Level | Bars needed before it |
| --- | --- | --- | --- |
| Golden Cross | EMA 20 goes above SMA 50 | price of SMA 50 | 50 |
| Death Cross | EMA 20 goes below SMA 50 | price of SMA 50 | 50 |
| RSI Oversold Bounce | RSI 14 goes back above 30 | none | 15 |
| RSI Overbought Drop | RSI 14 goes back below 70 | none | 15 |

## How it decides

- **The same calculation as the Daily Scan.** The averages come from the native scanner, and RSI is compared with two decimals, as the chart shows it. A test compares every bar with the answer of the Daily Scan.
- **Exactly 300 bars before the day.** Before, the first of these bars moved a little while the day went on. That could in theory change an earlier candle. No such case was found on real bars.
- **Up to 400 days back.** The 300 bars were looked for in the last 31 days. An NSE day has only seven bars of an hour and two of 4 hours, so long bars need more days. This replaces the limit of 31 days named in the [record of the candles](2026-12-25_IST_SCN_INTRADAY_CANDLES.md).
- **A short last bar counts as one bar.** On 1h the last bar of a session of 09:15 to 15:30 has 15 minutes. "Newest bars only" would have counted it and the bar before it as one.
- After a split or bonus, bars from before that date are not used, as with the candles. A symbol with too few bars is named in the notes, for each signal.

## How often the signals come

The rules of the app on the stored bars of BAJAJ-AUTO, BANKNIFTY and NIFTY, 57 to 60 days each: on 5m each signal came about 0.8 to 1.4 times a day for one symbol, on 15m about 0.3 to 0.6 times.

## What did not change

The nine intraday rules, the candle patterns and their matches on 5m and 15m, the Daily Scan, charts, imports, the live feed's saving and database tables. Saved settings keep their form. An older version of the app reads another time frame as 5m, ignores the signals, and leaves out alerts of other time frames than 5m and 15m from its history. No dependency was added. No market is named in the new code.

## Known limits

- Bars of seconds, ticks and ranges are not scanned. They are built from single trades, which takes much longer.
- A live scan looks after each save of the feed, about once a minute. A 1m match can come that much later.
- Short bars give more matches, so the limit of 50,000 is reached sooner.
- On long bars a day has few bars. A volume spike compares with 10 bars of the same day, so on 1h it is "not evaluated" until that number is made smaller.
- A replay under a new exchange name has no earlier days. The crosses then need 50 bars of that day: on 5m from 13:25 on, on 15m none.
- Own signal rules (step 3 of part 7c) are not built.

## Files

- New: `src-tauri-shell/src/database/intraday_scan_signals.rs`.
- Changed in `src-tauri-shell/src/`: `database.rs` (one line), `database/intraday_scan.rs`, `database/intraday_scan_candles.rs`, their tests and the live tests, `native_scanner/mod.rs` and `native_scanner/preset_signals.rs` (made visible inside the app, no other change).
- Changed in `src/`: `features/scanner/intradayScan.ts`, `features/alerts/intradayAlerts.ts`, `components/ScannerIntradaySection.tsx`, `components/IntradayRuleChoice.tsx`, `components/scannerIntradayStyles.ts`, `types/desktop.ts`, a comment in `features/charts/openIntradayMatch.ts`, and four test files.

Backup, in the worktree `.claude/worktrees/scanner-target-symbols-ui-1648bc/backups`: `pre_opencode_changes_20261225_114421_scanner_intraday_signals_timeframes`. Recovery: revert the change; no stored data depends on it.

## Checks, on Windows, with made-up data

- PASS: 43 focused Rust tests of the intraday and live scan, the candles and the signals, 5 of them new. The main new ones:
  - On 1m, 3m, 5m, 7m, 15m, 30m, 45m and 1h a scan finds exactly the candles and signals that a chart with all bars has on that day, with 60 days of bars.
  - Every bar gets the answer the Daily Scan gives when it is the last bar.
  - Candles and signals change nothing for the nine rules, and a scan as of an earlier time gives the same matches up to then.
  - A live scan on 3m, fed in parts, ends with the matches of a scan of the stored day.
  - 30s, ticks, ranges, 241m, 5h and D are refused.
- PASS: `rustfmt --check` of the changed Rust files.
- PASS: renderer typecheck, and the whole renderer suite (4,277 tests pass, 1 skipped, 5 of them new).
- Speed, 500 made-up symbols with five days each on 5m, 4 workers, in an unoptimized test build: 10.4 seconds with the nine rules, 9.5 with all candles added, 10.1 with the signals added. Long bars and a release build were not measured.
- The layout was looked at in a browser, with made-up results.
- Cargo ran directly from the worktree against the shared `target`.
- Not run: the application, a broker feed, the full Rust test suite, a release build.

## Windows checks

In a build with this change, together with the four checks of the [candles](2026-12-25_IST_SCN_INTRADAY_CANDLES.md):

1. Stored scan on 1h, then with "Other..." on 7 minutes. Expect results with that time frame, and Show opens the chart on it.
2. Stored scan on 5m with the four signals. On a chart with EMA 20 and SMA 50, a Golden Cross lies on the bar where the lines cross.
3. Newest bars only, 1, on 1h: expect only the last bar of the session.
4. Live, with a replay of two days in a row on 3m: expect new signal matches and, when chosen under Alerts, an alert.
5. Close the app and open it again. Expect the chosen time frame and signals to be kept.
