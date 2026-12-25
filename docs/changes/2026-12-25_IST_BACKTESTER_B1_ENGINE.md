# Backtester: the engine in Rust (phase B1) — 25 December 2026 IST

Phase B1 of the [plan](../plans/2026-12-25_IST_BACKTESTER_PLAN.md), on the branch `claude/backtester-b1-engine`, from `main @ 0ecdf1f9`, in [PR #394](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/394), not merged when this was written. Rust, and one TypeScript test with its fixture. It has no window yet, so there is nothing to see in the application and no rebuild is needed. The window is phase B2.

## What was built

The new module `src-tauri-shell/src/backtester/` takes a request, reads the daily bars of its symbols, and answers with trades and figures.

| File | What it does |
| --- | --- |
| `contract.rs` | The request and the answers, version 1 |
| `admission.rs` | Accepts a request, or refuses it with every reason |
| `flags.rs` | Bars to an entry value and an exit value for each bar |
| `simulator.rs` | Bars and flags to trades. It uses only its own types |
| `figures.rs` | Trades to figures, with the rule of 30 trades. It uses only its own types |
| `run.rs` | One symbol, from its bars to its answer |
| `job.rs`, `ipc.rs` | The run over the list, its events, its memory, and the commands `start_backtest`, `cancel_backtest`, `backtest_capabilities` and `page_backtest_trades` |

- **One at a time:** a backtest is a job in the Scanner's registry, so a backtest and a native scan never run together, and the message says which one is running. Closing the application cancels either.
- **Beside a trade:** the raw open of the entry day, and the raw open of the exit day for an exit at the open. An exit inside a bar, at a stop or a target, has no raw price of its own, so the raw close stands there and the field says so.
- **Outside the module:** `database/eod_data/backtest_facts.rs` reads whether a symbol is on built bars, and the days of its dividends, also of those under an older name.
- **In `native_scanner`:** the registry knows the kind of a run (`RunKind`), the text of a refused start names it, and one function of `ast.rs` can be used outside its folder. Nothing else changed.

## Settled while building, beyond the words of the plan

- A stop of 100% or more, a cost of 100% or more, a maximum of 0 bars and a date that is not in the calendar are refused too.
- A price of zero or less refuses the symbol, with the date, because there is no percentage of it.
- A trade that gains exactly nothing is neither a win nor a loss. It is counted as unchanged.
- A formula's RSI is not rounded and the chart's is, so a run whose formula uses RSI carries a note. The RSI of a signal rule is the chart's number.
- The label of a run says when some or all of its symbols are on daily bars built from intraday data, which are not adjusted.
- Buy and hold starts at the first bar on which an entry could be filled after the start date. It does not wait for the indicators to warm up.

## Open question for the owner

**An exit condition on a locked bar.** Section 6.5, step 1, goes to the next bar at once when a bar has one single price. So an exit condition is not looked at on such a bar. When the condition still holds on the next bar, the exit comes a day later. When it is a crossing, which is true on one bar only, it is lost, and the position stays open. A share that falls to its lower circuit is a case of this. The engine does what the plan says, and the test `an_exit_condition_on_a_bar_without_a_range_is_not_looked_at` holds it. The other way is that the exit is noted on the locked bar and waits for the next open that can fill. That is a change of a few lines.

## Review by a second agent

It read the code and not a summary, and answered the five reviewer checks of section 7: `simulator.rs` uses nothing outside its own types; no fill can happen on the signal's own bar; nothing is calculated on another basis than the one stated; the RSI of a signal rule is the chart's, and for a formula the difference is written on the run; no scan result changes. It found nothing serious, and 14 smaller points. Repaired: the label of a run on built bars, a discard that came just as a run ended, exits that still wait at the end were not counted, a raw price that cannot be read no longer costs the symbol its result, trades kept when the active database cannot be checked for a moment, the run is over before its last event, and several rules that no test held. The question above is the one point left to the owner.

## To know for the next phases

- **B2:** while a backtest runs, the Scanner's native start is refused, and the Scanner window then falls back to its slower TypeScript scan, as it does for a second scan today. So two jobs can still run side by side. The window should say that a backtest is running instead.
- **B2:** a cancel that comes before the run is let in finds nothing. The bridge should cancel again after the answer to the start, as `nativeScannerRun.ts` does.
- **B3:** a run over a list can mix symbols on adjusted prices with symbols on built bars. The label and a note say so. Whether built symbols stay out of the run's figures is to be decided.
- **Fixed prices in a strategy:** "close crosses above 500" compares adjusted prices. A later split or bonus changes the old adjusted prices, so the same request can then give other trades.

## Tests

72 Rust tests in `backtester::`. By the numbers of "Done when" in section 7 of the plan:

| No. | Test | Result |
| --- | --- | --- |
| 1 | Trades worked out by hand: entry and signal exit, stop, target, both in one bar, gap, bar without a range, signal on the last bar, open at the end, maximum bars | PASS |
| 2, 3 | 700 made-up bars, 18 cuts, 3 walks, a strategy of signal rules and one of formulas: closed trades and flags up to the cut are the same | PASS |
| 4 | Each refused thing with its reason, several at once, and a good request accepted | PASS |
| 5 | The chart's signal bars of 6 rules on 500 bars, and the numbers of 5 formulas to 9 decimals, written by TypeScript | PASS |
| 6 | 29 and 30 trades; 18 of 30 is 60%, 42% to 75% | PASS |
| 7 | 1, 2 and 4 workers give the same answer to the last digit | PASS |
| 8 | A run on a test database changes no byte of the database and of the price files, with and without adjusted files | PASS |
| 9 | `rustfmt --edition 2021 --check` on every changed Rust file | PASS |
| 9 | The existing `native_scanner` tests | PASS (179, and 1 ignored as before) |
| 9 | `backtester::` through `scripts/Invoke-EOD-SharedCargo.ps1` | Incomplete: to be run on the owner's PC |

Other checks, in a Linux cloud workspace with Rust 1.100.1:

| Check | Result |
| --- | --- |
| Whole Rust suite, without `resolves_standard_archive_paths`, which needs Windows paths | PASS: 2,073 passed, 40 ignored |
| `cargo check --all-targets`, with and without the India plugins | PASS |
| `cargo clippy --all-targets` | nothing in the new files |
| Renderer typecheck | PASS |
| Whole renderer suite | PASS: 4,383 passed, 1 skipped |

The Cargo script runs only in the owner's main folder with PowerShell 7. The same Cargo command was run directly: `cargo test --offline --locked --manifest-path src-tauri-shell/Cargo.toml --target-dir target --lib`.

## Windows checks, on the owner's PC

In PowerShell 7, in `E:\TA Projects\EOD Charting Platform`, on the branch `claude/backtester-b1-engine`, one command after the other:

```powershell
.\scripts\Invoke-EOD-SharedCargo.ps1 -Mode Preview -CargoAction test -CargoArguments @('--lib','backtester::')
.\scripts\Invoke-EOD-SharedCargo.ps1 -Mode Run -CargoAction test -CargoArguments @('--lib','backtester::')
.\scripts\Invoke-EOD-SharedCargo.ps1 -Mode Preview -CargoAction test -CargoArguments @('--lib','native_scanner::')
.\scripts\Invoke-EOD-SharedCargo.ps1 -Mode Run -CargoAction test -CargoArguments @('--lib','native_scanner::')
npm run typecheck:renderer
npx vitest run src/features/scanner/__tests__/backtesterSignalParity.test.ts
```

Expected: 72 tests of `backtester::` and those of `native_scanner::` pass, and 1 renderer test. Do not build the application for this.

- **Backup (in the cloud workspace, `backups/`):** `pre_opencode_changes_20261225_211510_backtester_b1_engine`, copied by hand, because the backup script needs PowerShell.
- **Recovery:** revert this change. No stored format, no setting and no database changed.
