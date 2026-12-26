# Backtester: the window and the chart marks (phase B2) — 26 December 2026 IST

Phase B2 of the [plan](../plans/2026-12-25_IST_BACKTESTER_PLAN.md), on the branch `claude/backtester-b2-window`, from `main @ 50f0e41b`, not merged when this was written. TypeScript, and one entry of the native menu in Rust. The engine of [phase B1](2026-12-25_IST_BACKTESTER_B1_ENGINE.md) is not changed. **The application must be rebuilt by the owner to see it.**

## What was built

The Backtester opens from Chart > Backtester in the application menu, in the native menu (macOS only), and from the command palette. It tests one strategy on the daily bars of the active chart's symbol.

| File | What it does |
| --- | --- |
| `src/platform/backtesterContract.ts`, `backtesterBridge.ts` | The request and the answers, and the only calls to the engine |
| `src/features/backtester/strategyRequest.ts` | A strategy to a request, or every reason why not |
| `src/features/backtester/strategyFormula.ts` | A typed formula to the expression the engine calculates |
| `src/features/backtester/strategyStore.ts` | Saved strategies, in the app settings under `eod.backtester` |
| `src/features/backtester/backtestRun.ts` | One run: start, cancel, let go, its trades page by page |
| `src/features/backtester/backtestActions.ts` | "Show on chart": finds, loads and scrolls the chart |
| `src/features/backtester/tradeMarks.ts` | Trades to arrows, and the check that comes first |
| `src/features/backtester/formatBacktest.ts` | Numbers and dates as text |
| `src/components/BacktesterWindow.tsx`, `BacktesterResults.tsx` | The window |

- **Strategy:** buy by a signal rule of the Signals window or by a formula; sell by either of them, a stop, a target or a maximum number of bars. It can be saved, loaded and deleted. It keeps its own copy of a signal rule and says when the rule was changed later.
- **Refusals:** each reason stands beside its field, and Run is off until all are gone.
- **Results:** which strategy, symbol and dates they belong to, the price label, the notes, the figures, buy and hold, and the trades with raw prices beside them. When the strategy or the dates are changed after the run, it says so.
- **Marks:** a blue ▲ for each entry and an orange ▼ for each exit, not the green and red of the user's own signals. With the optional blue and orange candles of Settings > Chart Colors they stand out less. They are only drawn: they cannot be selected, moved or deleted, and no workspace saves them.
- **When no mark is drawn**, and the window says why: Raw prices, other adjustments than the backtest's, another symbol or database, another time frame than D, Renko, and prices that are not those of the backtest, for example after a correction.

## Settled while building, beyond the words of the plan

- **A scan while a backtest runs** ends with "A backtest is running…" and keeps the last results. Before, it fell back to the slower TypeScript scan beside the backtest (section 6.8 of the plan). The chart-pattern button of the toolbar still falls back, as before. An alert scan waits too, also when some alerts would be checked in TypeScript.
- **Closing the window** lets go of the run and takes its marks away (decision D7). Minimizing keeps both. With an unsaved strategy it asks first.
- **A start that is refused** leaves the last result and its marks.
- **Formulas:** `sma`, `ema`, `rsi`, `ref` of a price, `crossover` and `crossunder`, comparisons and arithmetic. No "and" or "or", and no other indicator until phase B7. Names are written out as text; nothing is calculated.
- **A trade still open at the end** has an entry arrow and no exit arrow.

## Review by a second agent

It read the code and not a summary, and answered the four reviewer checks of section 8: no desktop call outside `src/platform`; no drawing reaches the saved workspace; the price-basis check cannot be skipped, because `tradeMarks` is the only way to the arrows and checks first; nothing is calculated in TypeScript. It compared about 8,250 random conditions through the formula engine and through the written-out expression, with no difference. It found no wrong calculation, and 15 points, all repaired: two older tests that counted or quoted changed lines, the button that went on saying "Cancelling...", scan results lost when a backtest kept a scan out, results that did not say what they belong to, marks over corrected prices, an unsaved strategy lost by Escape, wiring that no test held, a refused start that lost the last result, and smaller wordings. A third agent read the repairs and found four small points, repaired too.

## Tests

123 new tests in 8 files. By the numbers of "Done when" in section 8 of the plan:

| No. | Test | Result |
| --- | --- | --- |
| 1 | Application menu by command; native menu, palette and mount by source; closing | PASS |
| 2 | Save, load, rename, delete, read again from the settings; damaged and newer data are not touched | PASS |
| 3 | Every refusal at its field; a refused strategy has no request and Run is off | PASS |
| 4 | The run by its events; label, figures and trade list on the page | PASS |
| 5 | One arrow for each entry and exit on its day; Raw and eight other cases draw nothing and say why; the saved workspace is the same text before and after | PASS |
| 6 | Another active database lets go of the run, its marks and its trades | PASS |
| 7 | A search of the feature and the window for calculations and desktop calls | PASS |
| 8 | Renderer typecheck, whole renderer suite (4,506 passed, 1 skipped; 4,673 after the merge of `main @ cc1886f`), rustfmt on `main.rs` | PASS |

Other checks, in a Linux cloud workspace:

| Check | Result |
| --- | --- |
| `cargo test … backtester:: native_scanner::` | PASS: 251 passed, 1 ignored as before |
| Four requests made by the TypeScript code, accepted by the Rust admission (scratch test, not in the repository) | PASS |
| `cargo check` with the changed `main.rs` | PASS |
| The window in a WebKit page with a stand-in engine: form, figures, trades, arrows, the reason on a Raw chart, the question on closing | PASS by eye |
| `scripts/Invoke-EOD-SharedCargo.ps1` | run on the owner's PC, see below |
| `scripts/create-project-backup.ps1` | incomplete: it needs PowerShell, the backup was copied by hand |
| The real application on Windows, with real data | PASS, see below |

## Windows checks, on the owner's PC

In PowerShell, in `E:\TA Projects\EOD Charting Platform`, on this branch, one command after the other:

```powershell
.\scripts\Invoke-EOD-SharedCargo.ps1 -Mode Preview -CargoAction test -CargoArguments @('--lib','backtester::')
.\scripts\Invoke-EOD-SharedCargo.ps1 -Mode Run -CargoAction test -CargoArguments @('--lib','backtester::')
.\scripts\Invoke-EOD-SharedCargo.ps1 -Mode Preview -CargoAction test -CargoArguments @('--lib','native_scanner::')
.\scripts\Invoke-EOD-SharedCargo.ps1 -Mode Run -CargoAction test -CargoArguments @('--lib','native_scanner::')
npm run typecheck:renderer
npx vitest run src/features/backtester src/components/__tests__/BacktesterWindow.test.tsx src/platform/__tests__/backtesterBridge.test.ts src/features/charts src/features/workspace src/store
```

Run by the owner on 26 December 2026, on this branch at `d9312478`:

| Command | Result |
| --- | --- |
| `backtester::`, Preview and Run | PASS: 72 passed |
| `native_scanner::`, Preview and Run | PASS: 179 passed, 1 ignored as before |
| Renderer typecheck | PASS |
| The `vitest` command | 716 passed, 1 failed: the first case of `intradaySettingsDailyChart.test.ts` ran out of its 5 seconds. Alone it passed in 4.9 seconds. It is an older test that this phase does not touch, and [PR #404](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/404) makes it steady |

After a rebuild, in the application:

1. Open the Backtester from the application menu, from the native menu and from the command palette. Close it.
2. On the daily chart of a symbol, buy by the formula `MA = sma(close, 50)` and `BUY = crossover(close, MA)`, with a stop of 5. Run it. The label, the figures and the trades show.
3. "Show on chart": each arrow stands on the day and price of its row in the list. Check two entries and two exits.
4. Switch the chart to Raw. The arrows go, and the window says why. Switch back to Adjusted. They return.
5. Save the strategy, close the application, open it again and load the strategy.
6. Type `5 %` as the stop. The reason stands at the field and Run is off.
7. Use a signal rule of the Signals window as the entry, and compare a few entries with the marks of that rule on the chart. An entry is at the open of the day after its signal.
8. Change a strategy without saving and close the window with Escape. It asks first.
9. Save the workspace with marks on the chart, and open it again. No arrow is saved.
10. Open another database while a result is shown. The result and the arrows go, and it says why.

Done on 26 December 2026 by an assistant on the owner's PC, in a portable build from `6c172823` (SHA-256 begins `C450CBF0`), on NSE:AXISBANK, daily:

| No. | Result |
| --- | --- |
| 1 | PASS from Chart > Backtester and from the command palette. The native menu is shown on macOS only, so it was not tried |
| 2 | PASS: 8 trades, 7 closed at the stop with -5.19%, 1 still open, "too few to judge" |
| 3 | PASS: two entries at the open of their bars (82.20 on 2009-03-26, 104.40 on 2009-01-02), two exits within theirs (78.09 on 2009-03-31, 99.18 on 2009-01-09) |
| 4 | PASS: the arrows went in Raw with the reason, and came back in Adjusted |
| 5 | PASS |
| 6 | PASS: "This is not a number.", and Run is off |
| 7 | PASS: marks of the rule on 2008-12-16 and 2008-12-30, entries at the open of 2008-12-17 and 2008-12-31. The signal of 2008-12-18 fell inside a trade and was counted as such |
| 8 | PASS |
| 9 | PASS: the workspace saves itself, there is no command for it. After a restart no arrow was on the chart or in the saved workspace |
| 10 | PASS |

Seen beside the checks:

- **The marks of the user's own signal rule were gone after the restart**, though the rule was still on. Not caused by this phase: `ChartCanvas` gives the rules to the chart engine only when the rules change, and not when the chart gets a new engine, for example for a restored tab. `main` has the same code. This is the likely cause from reading; it was not reproduced. The correction is a task of its own.
- **Closing the whole application with an unsaved strategy asks nothing.** Only closing the window asks.
- **A result stays on screen after the strategy is changed**, as built, with the line that the strategy has changed since the run.

- **Backup (in the cloud workspace, `backups/`):** `pre_opencode_changes_20261226_020828_backtester_b2_window`, copied by hand, because the backup script needs PowerShell.
- **Recovery:** revert this change. Saved strategies stay in the app settings under `eod.backtester` and do no harm there. No database and no workspace format changed.
