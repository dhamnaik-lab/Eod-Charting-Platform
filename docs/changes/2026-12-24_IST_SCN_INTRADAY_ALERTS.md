# Scanner: alerts from the live scan — 24 December 2026 IST

Branch `claude/blissful-goldwasser-290710`, from `main @ 5bc5bc5d`. Tested in the application on 24 December 2026 with a replay, see [Result](#result-in-the-application). In [PR #356](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/356), merged on `main @ 50365b77`, and [checked again after the merge](2026-12-24_IST_MERGED_BUILD_APP_TEST_RESULTS.md). Part 8 of the [plan](../plans/2026-12-24_IST_SCANNER_REMAINING_WORK_PLAN.md); the owner approved the design on 24 December 2026. TypeScript and React only: no Rust, no database table and no dependency was changed or added.

## What it does

The Scanner's section Intraday has a third view, **Alerts**, beside Stored and Live. It is switched off until the user turns it on.

- **What gives an alert:** the chosen rules, for all symbols of the feed or for the symbols of chosen watchlists. The time frame is the one the live scan runs on. A rule must also be part of the running live scan; if it is not, the view says so. Changes count from the next pass.
- **How the user is told:** at most one toast for a pass, however many symbols match, with a button to the history. The same line is in the notification list. A sound can be switched on: one short tone for a pass.
- **History:** when the alert was given, its bar, time frame, symbol, rule and close, with Show on the chart. "Clear" empties it.
- **Closed Scanner:** the application listens from its start, so alerts and live results also come while the Scanner is closed or was never opened. A live scan still does not start by itself.

## When an alert is given

| Case | What happens |
| --- | --- |
| A new match in a later pass | One alert |
| The first pass, also after stop and start | No alert. The day already held it |
| The same rule on a later bar | A new alert |
| A match is withdrawn | No message. The history says "Withdrawn" |
| A withdrawn match comes back | The mark goes away. No second alert |
| A day is replayed again | No second alert while the first is in the history |
| A symbol that no pass could read before | No alert for the bars that were closed at the pass before |

## How it is remembered

The history is also the memory. The same exchange, symbol, rule, time frame and bar is not given again while it is in the history. The newest 2,000 alerts of the last 30 days are kept. After "Clear", a replayed day can give its alerts again.

Settings and history are saved in the profile's settings file, under the name `eod.intradayAlerts` in `pluginConfigurations`. The application holds the list and writes all of it at each save. It also hears the saves of the other windows, and puts back what two saves at the same time took from each other. If the file cannot be read, nothing is written over it and it is read again at the next pass.

## What did not change

Daily scans, daily alerts, their rules, history and "once per symbol/date" rule, and the Alert Manager; the live scan and its passes; imports, the live feed's saving, price files and database tables. No market and no market hours are named in the new code. A bar that is still forming gives no alert.

## Known limits

- An alert comes after the feed's save, up to about a minute after its bar closes.
- Matches that were made while the live scan was off give no alert. They are listed under Live as "At start".
- The backend does not tell that a match was withdrawn between two live scans. Its alert then has no mark.
- Some older windows save the whole settings file from a copy. The alerts repair this for themselves and for the window that saved at the same moment. A plugin that saves its settings in that moment is not heard.
- Watchlists belong to a database. After another database is opened, the lists that were last seen go on giving alerts; new choices are for the open database.
- Without a click in the application since its start, Windows may keep the tone silent.

## Files

- New: `src/features/alerts/intradayAlerts.ts` (rules), `src/features/alerts/intradayAlertStore.ts` (saving, toast, sound), `src/components/IntradayAlertsPanel.tsx` (the view), `src/components/scannerIntradayStyles.ts` (styles moved out of the section, unchanged) and four test files.
- Changed: `src/features/scanner/intradayScanStore.ts` (listens from the start, knows the rules of the live scan), `src/components/ScannerIntradaySection.tsx`, `src/RootApp.tsx`, `src/features/app/menuCommandRouter.ts` (the button of the toast), `src/features/scanner/intradayScan.ts` (one text moved here, one type made wider) and two test files.

Backup, in the worktree `scanner-slice-a-layout-46b439`: `backups/pre_opencode_changes_20261224_170127_scanner_intraday_alerts`. Recovery: revert the change. An older version of the application ignores the saved alerts.

## Automatic checks, on Windows, with made-up data only

- Renderer typecheck: PASS.
- After `main @ fff733d3` was merged into this branch: typecheck PASS; whole renderer suite, 4,169 tests PASS, 1 skipped. On a PC that was fully busy with other work, `intradayAlertStore.test.ts` and `intradayImportDailyChart.test.ts` ran out of their 5 seconds. With a limit of 60 seconds they pass.
- 37 new tests: PASS. The main ones:
  - A new match gives one toast and one tone, is in the history after a restart, and is not given again when the same day is replayed.
  - Every case of the table above.
  - 300 matches in one pass give one message, and all are kept.
  - Watchlists, also while another database is open.
  - The other settings and the daily alerts stay as they were. A settings file that cannot be read is not written over. One that cannot be written is told once. Two saves at the same time lose nothing.
- Component, Scanner, alert, signal, chart, intraday, workspace, app, platform, store, plugin, market mover, watchlist and chart pattern tests: PASS.
- The layout was looked at in a browser, with made-up alerts.
- Documentation references: FAIL on one older entry. `HANDOFF.md` names `tmp/fixtures/smooth-ui-qa-20261222/qa-report.md`, which is in the main project folder but not in a worktree. The entries of this change resolve.
- Not run: a broker feed, the full test suite. No Rust changed, so no Cargo test was run.

## Result in the application

Run by Claude on 24 December 2026 on a copy of the test database with a profile of its own. The feed was a 10x replay of BTCUSD of 24 October 2026, not a broker feed. The test builds were unoptimized: `20261224.172544` for checks 1 to 5, and `20261224.174926` after the repair below (SHA-256 of `EOD Chart.exe`: `83a640588c02a230fd66b0e68e85c4acc67c008530c4141c6d886f6dcfb70adc`). One rule for the build was changed only in the test, see "Found on `main`".

| Check | Result |
| --- | --- |
| 1. A live scan with alerts | PASS. The view starts as "Off". The first pass gave no alert, also after stop and start. Three new matches in one pass gave one toast, one tone and three lines in the history |
| 2. Scanner closed | PASS. The next match gave a toast, and its button opened the history |
| 3. Application closed and started again | FAIL once, then repaired, see below. After the repair: PASS |
| 4. The same day replayed again, after its copy was deleted | PASS. Five matches came again as "New" in the live list, and none of them gave an alert. A later match, which was not in the history, did |
| 5. Show, and the daily alerts | PASS. Show opened the bar. The daily rules, their history and their record of checked days in the settings file are the same as before the test |

**The fault that the test found.** Once, the newest alert was in the application but not in the settings file. The Scanner saves its own settings about half a second after a feed's save, from a copy of the file that it read a moment before. This is just when alerts come. **Repaired:** the alerts now hear every save of the settings file, and what two saves at the same time took from each other is put back. Two new tests show the fault without the repair. In the application, the two saves were made to meet on purpose in 40 turns. They met in 13, and the file held both every time.

**Also seen:** in this slow test build the replay feed saved less and less often after some minutes, because a save took long and the feed then rests ten times as long. A normal build was not measured.

A replay has no late ticks, so a withdrawn alert was tested with made-up data only. Watchlists were tested with made-up data only.

Evidence, in the worktree `scanner-slice-a-layout-46b439`: `tmp/fixtures/scanner-intraday-alerts-acceptance-20261224` (screens, tools, database copy, profile).

## Found on `main`, not part of this change

A build of `main @ 5bc5bc5d` does not start: it stays on "Loading the app...". This is so since PR #351 (`39f4f621`). The file `indicatorAlertContracts.ts` lands in a part of the program that runs too late. The owner's portable build of 24 December 2026, 16:56, holds the same files. The build before it, `EOD Chart Portable OLD-20261224-130113`, does not have the fault. For the test, one rule for the build kept that file in the right part; `vite.config.mts` is not changed. Repaired later the same day in [PR #357](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/357). `main` with that repair was merged into this branch.
