# Trial: six indicators in Rust, behind a switch — 2 January 2027 IST

The owner's idea of 2 January: every built-in indicator in Rust, and indicators from outside in TypeScript or Rust. This is the trial that comes first. The owner wrote "Build the trial". Branch `claude/rust-indicators-trial`, from `claude/faster-live-indicators` (PR #495) and `main @ 50e05043`. **Not merged, and not tested in the application yet. Merge #495 first.**

## What is different

- SMA, EMA, RSI, MACD, ATR and Bollinger Bands can be calculated in Rust, inside the chart window, as WebAssembly.
- **Off at first.** Ctrl+K, "Toggle Rust Indicators (trial)" turns it on and off for all charts. It is kept after a restart. It is in no menu and not in the settings.
- With the switch off, the charts do what they did before.
- A chart never waits for the Rust file. It uses TypeScript until the file is there, and goes on with TypeScript when the file cannot be loaded. The app then says so.

## Result

- **Values:** the same to the last digit. That is checked with 9 series of made-up prices, and with 1.6 million values of whole chart results.
- **Speed: no gain yet.** Eight charts of 22,500 one-second bars with these indicators take about 115 ms for one update with either version. Linux cloud computer, Node 22, made-up prices, calculation only.
- **Why:** the Rust sums themselves are quick. Most of the time goes into lists: the prices copied out of the bars, the results written into lists that can hold a gap, and clearing those lists from memory. Both versions do that.
- **What would make it faster:** charts that read plain rows of numbers (`Float64Array`, with `NaN` for a gap) instead of `Array<number | null>`. That touches the drawing, the legend, signals and alerts, so it is a step of its own.
- So what Rust gives now is one formula for chart, scanner and backtester, not speed.

## How it works

- `crates/eod-indicators`: the formulas. No dependency, no Tauri, no database, no market rules. RSI is not rounded here.
- `crates/eod-indicators-wasm`: the door for the chart window. The window writes rows of numbers into a table, calls a formula and reads the results.
- `src/indicators/rust/rustIndicators.ts`: loads the file and is the other side of the door. `eod_indicators.wasm` beside it is the built file, 24 KB. It is committed, so that a build or a test on the PC needs no extra Rust target.
- `src/indicators/fastFormulas.ts`: takes the Rust formula while the switch is on, and its own loop otherwise. It rounds RSI to two decimals and leaves the gap of MACD at a signal of exactly 0, as before.
- `src/features/charts/rustIndicatorSwitch.ts`: the switch.
- The cache of the indicators keeps the results of the two apart.
- After a change of the formulas: `npm run indicators:wasm` (it needs `rustup target add wasm32-unknown-unknown`), and commit the new file.

The scanner, the alerts and the backtester are not touched. They keep their own formulas until step 3 of the plan.

## Files

- New: the two crates, `scripts/build-indicators-wasm.mjs`, `src/indicators/rust/`, `rustIndicatorSwitch.ts`, `rustIndicators.test.ts`, `.github/workflows/rust-indicators-ci.yml`.
- Changed: `fastFormulas.ts`, `registry.ts`, `uiPreferences.ts` and its test, `useChartDisplaySync.ts`, `ChartEngine.ts` (`setRustIndicators`), `ChartCanvas.tsx`, `CommandPalette.tsx`, `RootApp.tsx`, `package.json`.

## Checks

| Check | Result |
| --- | --- |
| `cargo test` of both crates (10 tests), `rustfmt --check` and Clippy | PASS |
| `rustIndicators.test.ts`, new: Rust against the loops, zeros and negative values, a long history, a wrong file, the switch | PASS |
| All renderer tests (8,751 passed, 1 skipped as before, with `--testTimeout 30000`) | PASS |
| Type check, renderer build and the check of the built page | PASS |
| In the application, on Windows and on a Mac | Not run |

## To look at in the application

1. Ctrl+K, "Toggle Rust Indicators (trial)". A message says that the six are now calculated in Rust.
2. The last values of the six on a daily and on an intraday chart are the same with the switch on and off.
3. Close and open the app with the switch on. It opens as quickly as before, and shows no warning.
4. Eight live charts are as smooth with the switch on as with it off.
5. The same on a Mac: the message of point 1 comes, and no warning.
