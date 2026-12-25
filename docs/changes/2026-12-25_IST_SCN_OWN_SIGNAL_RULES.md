# Scanner: own signal rules on intraday bars — 25 December 2026 IST

On the branch `claude/scanner-own-signal-rules-0e0f2c`, from `main @ 4b8f79e2`, in [PR #373](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/373), merged on `main @ bd8aeb7c`, 25 December 2026. Part 7c, step 3, of the [plan](../plans/2026-12-24_IST_SCANNER_REMAINING_WORK_PLAN.md); the owner approved the [design](../plans/2026-12-25_IST_SCN_OWN_SIGNAL_RULES_DESIGN.md) on 25 December 2026. Rust and TypeScript. Not tested in the application.

## What it does

A rule made in the Signals window, such as "EMA 9 crosses above EMA 21" or "RSI goes above 60", can be ticked in Scanner > Intraday. It works in a stored scan, in a live scan and for alerts.

- **Where:** in the group Signals, below the four ready-made ones, by its name. All start switched off, also for alerts. The tick in the scan decides, not the switch of the rule for the chart.
- **A rule that cannot be scanned** is grey, with the reason. One that was ticked before stays ticked. The scan then names it and scans the others.
- **Signals window:** indicators are called "EMA 9" and "RSI 14", without their internal ids. "Other level..." takes any number, for example RSI 60 or a price of 1500.

| A rule can compare | Limits |
| --- | --- |
| Close, open, high, low, HL2, HLC3, OHLC4 | none |
| A fixed number | none |
| EMA and SMA | period 1 to 200, of any of these prices |
| RSI | period 1 to 100, of any of these prices |

Refused with the reason: every other indicator, one that is shifted, one with a time frame of its own, and one calculated from another indicator.

## How it decides

- **The bar of the crossing.** All four conditions match only on the bar on which the first side goes past the second, as on the chart. A crossing at the open counts.
- **The same calculation as the chart.** RSI has two decimals. A test compares the matches with the marks of the chart's own code, another with the Daily Scan.
- **The indicator as it is now.** A rule holds only the id of an indicator of a chart. The scan looks for it on the open charts, the active one first. When it is on none, the scan uses what the rule remembered at the last "Save & Apply": kind, period and price.
- **History.** A rule looks at 10 times its longest EMA period, 20 times its longest RSI period, or its SMA period and one more bar, and at least at 300 bars before the day. For more than 300 bars it looks further back than 400 days.
- **No rule changes another.** Each rule has its own number of bars. Candles and ready-made signals keep exactly their 300. If the longer history cannot be read, only the rules that need it are not judged.
- **Too few bars.** A bar needs as many bars before it as the period, for RSI one more. Otherwise the symbol is named in the notes. After a split or bonus, bars from before that date are not used.
- **Level** is the price of the second side, and a dash when RSI is involved.
- **Names stay.** A match, a note and an alert carry the name the rule had when the scan was started. It is still there after the rule was renamed or deleted.

## What did not change

The nine intraday rules, candles and ready-made signals with their matches, how the chart draws signals, the Daily Scan, database tables and dependencies. No market is named in the new code.

Saved signal rules get one more field. Older rules load as before. An older version of the app reads the new rules, ignores chosen own rules in the scan, and shows the id instead of the name in the alert history.

## Known limits

- At most 32 own rules in one scan, as in the Daily Scan.
- A live scan keeps the rules it was started with. A rule that is changed or deleted meanwhile goes on in it, and in its alerts, until that scan is stopped.
- A rule saved before this version remembers nothing yet. "Save & Apply" in the Signals window, with its chart open, adds it.
- Close to a split the chart can show another crossing, because it also uses the older bars.
- The Daily Scan still refuses rules with indicators of a chart. It can get the same as a later step.
- "Wilder Moving Average" is another indicator for the scan, so a rule with it is refused.

## Files

- New: `src-tauri-shell/src/database/intraday_scan_own_signals.rs` and its tests, `src/features/scanner/ownSignalRules.ts`, `src/features/signals/signalIndicators.ts`, two test files, and the fixture `src/features/scanner/fixtures/ownSignalRulesOnAChart.v1.json`.
- Changed in `src-tauri-shell/src/`: `database.rs` (one line), `database/intraday_scan.rs`, `database/intraday_scan_signals.rs`, `database/live_scan.rs` and their tests; `native_scanner/mod.rs` and `native_scanner/custom_signals.rs` (made visible inside the app, no other change).
- Changed in `src/`: `engine/types.ts`, `features/signals/signalRules.ts`, `features/scanner/intradayScan.ts`, `features/alerts/intradayAlerts.ts`, `components/SignalSettingsDialog.tsx`, `components/IntradayRuleChoice.tsx`, `components/ScannerIntradaySection.tsx`, `components/IntradayAlertsPanel.tsx`, `components/ChartCanvas.tsx`, `types/desktop.ts`, `platform/types.ts`, `platform/tauriDesktop.ts` and six test files.

Backups, in the worktree `.claude/worktrees/new-session-52fbd1/backups`: `pre_opencode_changes_20261225_140653_scanner_own_signal_rules` and `pre_opencode_changes_20261225_143117_scanner_own_signal_rules_docs`. Recovery: revert the change. Saved rules and settings stay readable.

## Checks, on Windows, with made-up data

- PASS: 53 focused Rust tests of the intraday and live scan, the candles, the signals and the own rules, 11 of them new. The main new ones:
  - A rule matches on the bars that the chart's own code marks: 12 rules with EMA, SMA and RSI of periods 1 to 200 and several prices. The marks are recorded by a renderer test.
  - Every bar of a made-up walk gets the answer of the Daily Scan, for 676 rules it knows.
  - On 15m, 1h and 4h a scan finds the crossings, and the levels, of a chart with all bars, also with EMA 200. On 4h that takes almost three years of bars.
  - Own rules change no match of the nine rules, the candles and the ready-made signals, and none of each other. A scan as of an earlier time gives the same matches up to then.
  - Bars of an old month that are out of date stop only the rule that needs them.
  - A live scan, fed in parts, ends with the matches of a scan of the stored day.
  - Wrong rules, rules that are not described and more than 32 are refused.
- PASS: `rustfmt --check` of the changed Rust files.
- PASS: renderer typecheck, and the whole renderer suite (4,335 tests pass, 1 skipped, 32 of them new).
- Speed on 5m, made-up symbols, 4 workers, in an unoptimized test build: 500 symbols with five days took 12.2 seconds with the nine rules and 12.4 with four own rules added. 100 symbols with 40 days took 3.3 and 7.2 seconds, because one of the four rules has an EMA 200 and reads 2,000 bars. A release build was not measured.
- The layout was looked at in a browser, with made-up results.
- Cargo ran directly from the worktree against the shared `target`.
- Not run: the application, a broker feed, the full Rust test suite, a release build.

## Windows checks

In a build with this change, together with the open checks of the [candles](2026-12-25_IST_SCN_INTRADAY_CANDLES.md) and the [signals](2026-12-25_IST_SCN_INTRADAY_SIGNALS_TIME_FRAMES.md):

1. On a 5m chart with EMA 9 and EMA 21, open Signals and add a rule. Expect the names "EMA 9" and "EMA 21" in the lists. Save it as "EMA 9 crosses above EMA 21".
2. Scanner > Intraday > Stored, 5m, this chart's symbol. Open the group Signals, tick the rule and scan. Expect the arrows of the chart on the latest trading day as matches, and Show opens the chart on that bar.
3. Add a rule RSI 14 above 60, typed with "Other level...". Expect matches without a level.
4. Remove EMA 9 from the chart and scan again. Expect the same matches. Add a rule with MACD. Expect it in grey with the reason.
5. Live, with a replay: tick the rule in the scan and under Alerts. Expect an alert with its name. Delete the rule. Expect the name to stay in the history.
6. Close the app and open it again. Expect the ticks to be kept.
