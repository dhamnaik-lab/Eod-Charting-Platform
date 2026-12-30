# Backtester: plan for the remaining phases, B3 to B9

- **Date:** 27 December 2026 IST
- **Status:** approved by the owner (decisions E1 to E10), built in full on local branch `antigravity/backtester-b3-b9` on 27 December 2026 (B3 -> B4 -> B7 -> B8 -> B9 -> B5 -> B6; [change record](../changes/2026-12-27_IST_BACKTESTER_B3_TO_B9.md)), rebuilt into Windows portable build `20261227.110909` (SHA-256 `157D18EA...2B09A77`), and verified in the application (9/9 section 13 checks + Help FAQ PASS on isolated database copies; [results](../changes/2026-12-27_IST_BACKTESTER_B3_TO_B9_APP_TEST_RESULTS.md)). Merged in PR #417, `main @ 479fa5b2`.
- **Project root:** `E:\TA Projects\EOD Charting Platform`
- **Written against:** `main @ 197ff239`. Line numbers drift; file and function names are the reference.
- **Belongs to:** the [design and build plan](2026-12-25_IST_BACKTESTER_PLAN.md) of 25 December 2026, called "the first plan" here. Its sections 3 (rules), 6 (design), 12 (project rules) and 13 (must not change) stay in force. This document replaces its sections 9, 10 and 11.
- **Already merged:** B1, the engine ([record](../changes/2026-12-25_IST_BACKTESTER_B1_ENGINE.md)), and B2, the window ([record](../changes/2026-12-26_IST_BACKTESTER_B2_WINDOW.md)).

This document is self-contained together with the first plan. Do not rely on any earlier chat.

---

## 0. The prompt to paste

```text
PROJECT
E:\TA Projects\EOD Charting Platform (Tauri 2 + React + TypeScript + Rust, Windows, PowerShell 7).
Do not rely on earlier chat memory. The files named here are the source of truth.

GOAL
Build the remaining Backtester phases in one run, in this order:
B3 lists and baselines -> B4 patterns -> B7 indicators and formulas -> B8 stopped symbols and full history
-> B9 dividend cash -> B5 intraday -> B6 saved runs.
B10 (paper trades) is NOT part of this: it needs Bar Replay, which does not exist.

THE PLAN
docs\plans\2026-12-27_IST_BACKTESTER_REMAINING_PHASES_PLAN.md
If it is not in the project folder, copy it there from
E:\TA Projects\EOD Charting Platform\.claude\worktrees\backtester-remaining-steps-227c2f\docs\plans\
If it is in neither place, stop and say so.

READ FIRST, IN THIS ORDER
1. AGENTS.md
2. The plan above, completely
3. docs\plans\2026-12-25_IST_BACKTESTER_PLAN.md, sections 3, 6, 12 and 13
4. docs\changes\2026-12-25_IST_BACKTESTER_B1_ENGINE.md and docs\changes\2026-12-26_IST_BACKTESTER_B2_WINDOW.md
5. For each phase, only the files its section names. Do not scan the repository.

MY APPROVAL
I approve this work: creating and editing the files each phase names, their tests, and the documents of
section 12 of the plan. I accept decisions E1 to E10 of the plan. Do not ask me again between phases.
GEMINI.md says to wait for approval before editing: this is that approval. Where GEMINI.md and AGENTS.md
differ on commands, AGENTS.md wins.
You may make local commits on the new branch, one or more for each phase.
Not approved: push, pull request, merge, application or release build, deleting files you did not create,
any write to "EOD DATABASE" or another real database, new packages or crates.

SETUP
1. Work in the project folder itself, not in a worktree: scripts\Invoke-EOD-SharedCargo.ps1 runs nowhere else.
2. git status --short. The one change to expect is src-tauri-shell/gen/build-info.json. Leave it as it is and
   never commit it. If anything else is changed, stop and report.
3. git fetch origin, then: git switch -c antigravity/backtester-b3-b9 origin/main
   If that branch already exists, switch to it and go on from the progress table (see RESUME).
4. Create docs\changes\<today>_IST_BACKTESTER_B3_TO_B9.md with the progress table of section 11 of the plan.

FOR EACH PHASE
1. Read its files. Back up the files you will edit:
   scripts\create-project-backup.ps1 -ShortName <name> -Paths <paths>
2. Build it as its section says. The engine is Rust. TypeScript builds the request and shows the answer;
   no price, indicator, signal, trade or figure is calculated in TypeScript.
3. Write the tests of its "Done when" list and run them. Rust only through the wrapper, one command at a time:
   .\scripts\Invoke-EOD-SharedCargo.ps1 -Mode Preview -CargoAction test -CargoArguments @('--lib','backtester::')
   .\scripts\Invoke-EOD-SharedCargo.ps1 -Mode Run -CargoAction test -CargoArguments @('--lib','backtester::')
   rustfmt --edition 2021 --check <changed Rust files>
   npm run typecheck:renderer
   npx vitest run <the changed feature folders>
4. Check your own diff against its "Reviewer checks" by reading the code again.
5. Fill in its row of the progress table with the real results, commit, and go on to the next phase.

GATES
- Do not begin a phase while a test of the phase before it fails.
- Never weaken, skip or delete a test to make it pass. A test may change only where the plan changes the
  behaviour it checks; list each such test in the change record.
- All existing tests of backtester:: and native_scanner:: must keep passing. Scanner results must not change.
- If one part of a phase cannot be built as written, build the rest, write down what is missing and why,
  and go on only if later phases do not need it.
- Stop and report if a rule of section 3 of the first plan would have to be broken, if a file format of
  prices would have to change, or if the same failure remains after three real attempts.

RESUME
If the run is interrupted, I paste this same prompt again. Read the progress table and git log, and go on with
the first phase that is not marked done. Do not repeat finished phases.

AT THE END
1. Run once: backtester::, native_scanner::, npm run typecheck:renderer, npx vitest run,
   rustfmt --check on every changed Rust file, scripts\validate-change.ps1 -Profile docs.
2. Update the documents of section 12 of the plan. Commit.
3. Report: phases done and not done, files changed, each command with PASS, FAIL or incomplete, measured
   times and memory, tests that were changed and why, risks, and the application checks of section 13 that
   I have to do after I rebuild. Never report a check as passed that you did not run.
```

---

## 1. Goal, scope and order

**Goal.** Finish the Backtester: many symbols, patterns, more indicators, stopped symbols, dividends, intraday and saved runs. A result must still be one that a person could really have had.

| Order | Phase | What the user gets | Main work |
|---|---|---|---|
| 1 | B3 | Watchlists, a whole exchange, two baselines, warnings, a turnover filter | Rust and window |
| 2 | B4 | A chart or candlestick pattern as the entry | Rust, small window part |
| 3 | B7 | "and" and "or", seven more formula functions, six more indicators | Rust with fixtures, formula text |
| 4 | B8 | Symbols that stopped trading; more than 5,000 bars | Rust, small window part |
| 5 | B9 | Dividends in the return, as an option | Rust, one field |
| 6 | B5 | Same-day trades on 1-minute to 4-hour bars | Rust and window |
| 7 | B6 | Saved runs | Rust and window |

**Why this order.** B6 comes last so that its file holds what all other phases add to a result. B5 comes late because it adds times to a trade. B4 needs the list runs of B3.

**Out of scope:** paper trades (B10), a history of series (section 7), short selling, options, a portfolio with shared capital, optimisation of parameters, orders, broker connections, and any AI service.

---

## 2. Decisions this plan takes

The owner accepts these by pasting the prompt. Each can be changed before that by editing this table.

| No. | Question | Decision |
|---|---|---|
| E1 | Symbols on daily bars built from intraday data, in a run over a list | They are listed with their own figures, but left out of the run's figures and of both baselines, because those bars are not adjusted. If every symbol of the run is one of them, they are counted, as today |
| E2 | Which series of an exchange are chosen at first | The `defaultSeriesFilters` of the exchange's profile. For NSE: EQ, BE, BZ, SM, ST, SZ. For BSE: A, B, EQ, M, MT, T, X, XT. The user can change the list or take all series |
| E3 | The second baseline | The average return of all counted symbols of the run over the same days as each trade, from closing prices, after the same costs. Section 4.4 has the exact rule |
| E4 | Patterns as an exit | No. A pattern is an entry source only, and only bullish results count |
| E5 | Order of indicators (D9 of the first plan) | ATR, MACD, Bollinger Bands, ADX with +DI and -DI, Supertrend, Stochastic |
| E6 | Stopped symbols | A symbol has stopped trading when its last bar is more than 90 calendar days before the last date of its exchange. An open trade then ends at its last close and counts. Old names of renamed companies are never tested as symbols of their own |
| E7 | Dividends | An option, off at first. The cash is added on the ex-date, without tax and without buying more shares |
| E8 | Intraday closing time | A "square off at" time. The default is 15 minutes before the end of the day session of the exchange's intraday settings. Without a day session the user has to enter it |
| E9 | Saved runs | A file of its own in the database folder, written only when the user presses Save. At most 200,000 trades of a run are saved. Nothing is deleted without the user |
| E10 | B10 | Left out until Bar Replay exists |

---

## 3. What was checked on 27 December 2026

Read in the code, and counted in `EOD DATABASE\market-data.sqlite3` without writing to it. These facts correct or add to the first plan.

| Fact | Meaning for the work |
|---|---|
| `corporate_actions` **has** a column `cash_amount`. It is added in `bootstrap.rs` by `ensure_column`. All 15,493 dividends of the database have a value | The first plan says there is no amount in rupees. That is wrong. B9 can be built |
| `corporate_actions.source_ref`, `ratio_num`, `ratio_den` and others exist too, but not in the first `CREATE TABLE` | A test database must be made with the existing helpers, not by hand |
| `MAX_TARGETS` of the Backtester is the Scanner's `MAX_EXPLICIT_TARGETS`, 5,000 | A whole exchange cannot be sent as a list of targets. The engine has to list the symbols itself |
| Active symbols: NSE 5,478, BSE 22,836. With the series of E2: about 3,350 and 11,265 | Size of a normal run |
| Adjusted store: NSE 7.2 million bars, BSE 27.1 million, counted at most 5,000 for each symbol | Memory of the baselines, section 4.4 |
| 843 BSE, 625 NSE and 8 BSE index symbols have more than 5,000 bars | They are cut today. B8 removes the cut |
| Inactive symbols: NSE 2,340 unknown and 1,314 old names; BSE 1,968 | Their raw price files exist (9,125 NSE files against 5,477 adjusted ones). Prices are calculated from the raw file when they are read |
| The names of renamed companies are in `instrument_identity_history`, and `resolve_instrument_context` in `eod_data.rs` already joins them | An old name read as a symbol would count a company twice |
| Only the series of today is stored (`instruments.series`, `series_as_of_date`) | A series history cannot be built from the database. It stays out, and the result says so |
| The Rust expression has "and" and "or", and so has the parser in `nativeScanAst.ts`. The refusal stands in `formulaConditions` of `strategyFormula.ts` | B7 needs no new operators in Rust |
| The chart's ATR is Wilder's and starts with the second bar (`technicalindicators`). The engine's `atr` in `ast.rs` is a plain average | A second, own ATR is needed. The Scanner's stays as it is |
| `onSymbol` in `backtestRun.ts` copies the whole list for each symbol, and `BacktesterResults.tsx` draws every row | For thousands of symbols this stops the window. B3 changes it to pages |
| `scripts/Invoke-EOD-SharedCargo.ps1` refuses every folder but the project root | The work must be done in the project folder, not in a worktree |
| Bar Replay is not in the application. `live_feed_replay.rs` is a test feed | B10 cannot be built |

---

## 4. Phase B3: lists, a whole exchange, baselines

### 4.1 Files to read first

`src-tauri-shell/src/backtester/` (`contract.rs`, `admission.rs`, `run.rs`, `job.rs`, `ipc.rs`), `src-tauri-shell/src/native_scanner/universe.rs`, `src/features/backtester/` (`backtestRun.ts`, `strategyRequest.ts`, `backtestActions.ts`), `src/components/BacktesterWindow.tsx`, `src/components/BacktesterResults.tsx`, `src/platform/backtesterContract.ts`, `src/platform/backtesterBridge.ts`, `src/features/watchlists/watchlistService.ts`, `src/plugins/india-ca/exchangeProfiles.ts`.

### 4.2 The request

Add to `BacktestRequestV1`, all optional, so that today's requests stay valid under version 1:

```rust
/// Instead of `targets`: the engine lists the symbols.
pub universe: Option<BacktestUniverseV1>,
pub filters: Option<EntryFiltersV1>,

pub struct BacktestUniverseV1 {
    pub exchange: String,
    /// Empty or missing: every series.
    pub series_in: Option<Vec<String>>,
}

pub struct EntryFiltersV1 {
    /// Rupees. The average of close x volume over the 20 bars that end on the signal bar.
    pub min_average_turnover: Option<f64>,
}
```

- `targets` becomes `#[serde(default)]`. Exactly one of `targets` and `universe` must be given; otherwise refuse with the field `targets`.
- `admit` checks the form of the universe. The symbols are listed in `ipc.rs` when the run is prepared, with `enumerate_targets` and `UniverseSourceV1::ExchangeFilter { active_only: Some(true) }`. An exchange without symbols is refused with its reason. The limit of 5,000 holds only for explicit targets.
- `BacktestCapabilitiesV1` tells the window what the engine can do; extend it where a phase adds something.

### 4.3 The run

- **Symbol results stay in Rust.** `KeptRun` also keeps every `SymbolResultV1`. A new command `page_backtest_symbols` gives a page of at most 200, sorted by list order, total profit, closed trades or name, rising or falling. Equal values are ordered by their place in the list. Register it in `main.rs` beside `page_backtest_trades`.
- **`backtest:symbol` is removed.** The window asks for the first page after `backtest:complete`. Progress still comes from `backtest:progress`.
- **The end event carries counts, not long lists.** The four lists of symbols in `BacktestCompleteEventV1` become counts. The page command takes a filter: all, tested, not tested, built bars, cut, calculated.
- **Built bars (E1).** `Collector` leaves such a symbol out of the run's tally unless all tested symbols are of that kind. The result says how many were left out.
- **Turnover filter.** Applied in `run.rs` to the entry flags before the simulator. A signal bar with fewer than 20 bars up to it does not pass. Count `entries_under_turnover` for each symbol and the run. It uses adjusted closes and volumes; the window says "about", because demergers and rights change the price and not the volume.

### 4.4 The two baselines

New file `src-tauri-shell/src/backtester/baseline.rs`. Pure: closes and trades in, numbers out.

**1. Buy and hold.** The average of `buy_and_hold.return_pct` over the counted symbols, with their number.

**2. The same days.** For each closed trade, what did the average symbol of the run do in the same time?

- **Start:** the close of the trade's signal date. The entry is at the open right after it.
- **End:** the close of the exit date. For an exit at the open, the close of the last date of the run's calendar before the exit date.
- **Calendar:** all dates on which at least one counted symbol has a bar.
- **A symbol counts** when its first bar is on or before the start and its last bar is on or after the start. Its price at the end is its last close up to that date, so a symbol that stopped in between counts with its last price. The traded symbol itself counts too.
- **Costs:** the same percentage on each side, through `gain_between`.
- **Result:** the average over the trades, beside the run's own average return. Shown only from 30 closed trades, as all rates.

**How to calculate it.** Each worker hands over the dates and closes of its symbol as `u32` and `f32`. `Collector` counts how many trades fall on each pair of start and end. At the end, one table of closes by date and symbol is filled forward, and each pair needs one walk over two rows. Pairs may be shared among the workers; the sums are added in one fixed order.

**Memory, calculated:** the table needs 4 bytes for each date and symbol.

| Run | Symbols | Table, about 5,000 dates |
|---|---|---|
| NSE, series of E2 | 3,350 | 67 MB |
| BSE, series of E2 | 11,265 | 225 MB |
| BSE, all series | 22,836 | 457 MB, and about 217 MB for the closes before it |

Limit the table to 600 MB. Above that, baseline 2 is left out and the result says why. Write the measured peak into the change record.

### 4.5 The window

- **Run on:** the active chart's symbol, watchlists, or an exchange. `BacktestRunInput` and `BacktestRun` get a scope instead of a single target; `isResultOf` compares the scope.
- **Watchlists:** one or several, with their number of symbols. New `src/features/backtester/runScope.ts` joins them, keeps every exchange and removes doubles by `exchange:symbol`. More than 5,000 symbols are refused with the number. The list is read again at the start of a run, and the result keeps the names of the lists.
- **Exchange:** the exchanges of the database, and the series with the defaults of E2.
- **Results:** the figures, both baselines, the notes, and the symbol table in pages of 200 with "Load more" and sorting. "Show on chart" stays for each row.
- **Words that must stand on the result:**
  - Every list run: "A study of trades, not of a portfolio. Each symbol is tested on its own."
  - Watchlists: "This list was chosen today. A list of today's good shares tests better on the past than it would have traded."
  - An exchange: "Shares that stopped trading are left out. That makes results look better than they were."
  - An exchange with chosen series: "Today's series is used for all past years."

### 4.6 Done when

1. A list with NSE and BSE symbols keeps all of them, and doubles are removed.
2. A symbol gives the same trades in a list run and alone.
3. A run over an exchange of more than 5,000 made-up symbols works. Two sources, or none, are refused.
4. Each baseline is worked out by hand in a test, with a symbol that starts late and one that stops early. The answer is the same with 1, 2 and 4 workers.
5. A symbol on built bars does not change the run's figures.
6. The turnover filter: a bar below, one above, and one with too few bars before it.
7. Cancelling a list run shows what was finished, marked as cancelled, and no baselines.
8. The page command: sorting, filter, last page, and the end after another database is opened.
9. A window test with 3,000 symbols draws at most 200 rows at first.
10. The words of 4.5 are shown in their cases, and the 30-trade rule holds for each symbol, the run and baseline 2.
11. Time and peak memory of an NSE run are recorded, on a marked copy of the database (section 10).

**Reviewer checks:** does anything claim to be a portfolio result? Does any baseline use a price after the trade's end? Can the window still receive thousands of events or rows at once?

---

## 5. Phase B4: patterns as an entry

**Files to read first:** `src-tauri-shell/src/native_scanner/patterns.rs`, `candlestick_patterns.rs` (`CandleProps`, `detect_at`, `candlestick_meta`), `scan_full_pattern_history` in `scan.rs`, `flags.rs`, `admission.rs`.

**Design**

- `SignalSourceV1::Pattern { id }` exists and is refused today. Admit it as an entry when the id is one of `NATIVE_PATTERN_IDS`. As an exit it stays refused (E4).
- **Candlestick pattern:** `CandleProps::compute` once, then `detect_at` for each bar. Refuse a pattern whose `direction` is not bullish.
- **Chart pattern:** `evaluate_pattern_rule` for each bar on the last 520 bars up to it (`PATTERN_MAX_WINDOW_BARS`), as `scan_full_pattern_history` does. A match counts only when the result's direction is bullish.
- **Entry bar:** the first bar of a run of matches. "Not known" counts as no match. Never use the start or end date of the pattern itself.
- **Save time:** judge no bar before `first_entry_index - 1`. That one bar is needed to know whether a run began earlier.
- `flags_for` needs the symbol, the first index and the cancel flag. Check the cancel flag for each bar.
- **Window:** a third entry source, "Pattern", with a searchable list. Use the names the Scanner shows and leave out patterns that can only be bearish or neutral. Take the ids from `NATIVE_SUPPORTED_PATTERN_IDS`.

**Speed, estimated from section 4.4 of the first plan:** about 0.2 ms for one chart pattern on one bar. So one symbol with 5,000 bars needs about 1 second, the NSE series of E2 some minutes with 4 workers, and all of BSE more than 20 minutes. **Measure before setting a limit:** one symbol and 100 symbols. Then set the largest number of symbols for a chart pattern so that a run stays under 30 minutes, and give the number in the refusal. Candlestick patterns need no such limit.

**Done when**

1. The entry bars do not change when the history is cut, on at least 12 cuts, for one chart pattern, one gap and one candlestick pattern.
2. The entry bars equal the first bars of the Scanner's grouped history for the same symbol and pattern, where its result is bullish.
3. A start date in the middle of a run of matches gives no entry on that date.
4. A bearish or neutral candlestick, an unknown id and a pattern as an exit are refused with the reason.
5. The two times are recorded, and the limit follows from them.

**Reviewer checks:** can an entry use the start or end date of a pattern? Is `scan.rs` unchanged in what it does?

---

## 6. Phase B7: formulas and indicators

**Files to read first:** in `ast.rs` the types, `parse_expr`, `parse_native_scan_request` and `evaluate_expression`; in `nativeScanAst.ts` the class `NativeExprParser` and `compileNativeScannerExpression`; `src/features/backtester/strategyFormula.ts`; `calculateRollingExtreme`, `calculateChange`, `applyAbs` and `applyExtrema` in `src/modules/formulaEngine/customFormulaEngine.ts`; the chart files named below; `src/features/scanner/__tests__/backtesterSignalParity.test.ts`; `src/indicators/__tests__/prefixStability.test.ts`.

**The Scanner must not change.** New functions are read only when the caller asks for them:

- Rust: a new parse function for the Backtester with a flag, beside the existing ones that pass flags to `parse_native_scan_request`. The Scanner's functions go on refusing the new nodes.
- TypeScript: an option of `compileNativeScannerExpression`, off by default.
- The chart's formula engine is not changed. `strategyFormula.ts` finds the conditions of a text with "and" or "or" through the native parser, by the kind of each expression.

**Functions**

| Formula | Must equal |
|---|---|
| `and`, `or`, `&&`, `\|\|` | `binary_point` in `ast.rs`, with values that are not known yet |
| `highest(x, n)`, `lowest(x, n)`, `change(x[, n])`, `abs(x)`, `min(a, b, …)`, `max(a, b, …)` | The chart's formula engine |
| `ref(x, n)` for any series, not only prices | The chart's formula engine, for `n` of 0 or more. A negative number is refused |

**Indicators, in the order of E5**

| Formula | Chart file under `src/indicators/standard/` |
|---|---|
| `atr(n)` | `volatility/atr.ts` |
| `macd(x, fast, slow, signal)`, `macdsignal(…)`, `macdhist(…)` | `momentum/macd.ts` |
| `bbupper(x, n, dev)`, `bbmiddle(…)`, `bblower(…)` | `volatility/bollinger.ts` |
| `adx(n)`, `plusdi(n)`, `minusdi(n)` | `trend/adx.ts` |
| `supertrend(n, mult)`, and `supertrenddir(n, mult)` with 1 for up and -1 for down | `trend/supertrend.ts` |
| `stochk(n, smooth, signal)`, `stochd(…)` | `momentum/stoch.ts` |

- `atr(n)` in a strategy is a **new** node. The Scanner's `Atr` stays a plain average and stays refused here.
- The existing limits for periods, nodes and depth hold for the new nodes.
- State the rounding of each one in the change record. The chart rounds RSI to 2 decimals; do not assume it of the others.

**Proof.** One new fixture, `src/features/scanner/fixtures/backtesterIndicatorParityFixtures.v1.json`, written by a TypeScript test from the chart's own functions. It holds **the value on every bar**, with the first bars as "not known", for two sets of parameters on at least 400 made-up bars, plus a set with equal highs and lows. Rust reads it with `include_str!` and compares to 1e-9, relative for values above 1.

**Done when**

1. Every function and indicator passes the fixture on every bar, and the first known bar is the same.
2. The values up to a cut are the same with and without the later bars, on 12 cuts.
3. `BUY = close > sma(close, 50) and rsi(close, 14) < 40` runs from the window's text to trades.
4. The Scanner refuses each new function as before, in Rust and in TypeScript, and its fixtures pass unchanged.
5. `ICHIMOKU`, `ZIGZAG`, `FRACTALS`, `AUTO_KEY_LEVELS` and `AUTO_TREND` cannot be used, and an unknown function names the ones that can.
6. The hint in the window lists the functions.

If one indicator cannot be made equal, leave it out, write down the difference, and go on with the next one.

**Reviewer checks:** is any value compared only as "matched or not"? Can a formula reach a later bar? Is the Scanner's accepted language unchanged?

---

## 7. Phase B8: symbols that stopped trading, and full history

**Files to read first:** `run.rs`, `backtest_facts.rs`, `resolve_instrument_context` in `eod_data.rs`, `scan_full_pattern_history` in `scan.rs` for its reading by pages, `database_source.rs`.

**Inactive symbols**

- `BacktestUniverseV1` gets `include_inactive: Option<bool>`, off at first. The query is the Backtester's own; `universe.rs` keeps its behaviour. It leaves out every instrument with `lifecycle_status = 'OLD_SYMBOL'`, and two symbols that `resolve_instrument_context` leads to the same current symbol count once.
- With it on, the warning about missing shares changes to: "Shares that stopped trading are included as far as this database has them."
- An inactive symbol often has no series. With chosen series, say how many symbols were left out for having none.

**Trades in a stopped symbol (E6)**

- The last date of an exchange is the newest `last_trade_date` of `adjusted_eod_sync_state` for it, but not after the run's end date.
- In `run.rs`, after the simulator: a trade with `OpenAtEnd` in a stopped symbol gets the new reason `stopped-trading` and a gain at the last close through `gain_between`, and counts in the figures. `simulator.rs` is not changed.
- **The one exception to rule 4** of the first plan: that a symbol has stopped is known only 90 days after its last bar, so a run cut within those days still shows the trade as open. The cut tests leave out trades with this reason, and nothing else.
- The result shows how many trades ended like that, their profit, and the run's total profit if those shares had become worthless: "A share that stopped trading can often not be sold at its last price."

**Full history**

- Read a symbol with more than 5,000 bars in pages: ask again with the date of the page's oldest bar as the end, and check that the shared bar is the same, as `scan_full_pattern_history` checks its overlap. A difference refuses the symbol.
- Do the same for the raw prices beside the trades. `MAX_WINDOW_BARS` and the readers are not changed.
- Stop at 20,000 bars; `cut` then says so. The note about 5,000 bars in the window changes with it.
- Baseline 2 gets more dates; its memory limit holds.

**Not possible now: a series history.** The database holds only today's series, and collecting it would change the Bhavcopy import, which this work must not touch. The words of 4.5 stay.

**Done when**

1. An old name and its new name give one symbol, with the history of both.
2. A trade open in a stopped symbol ends with `stopped-trading` and counts; in a symbol that still trades it stays open; the 90-day limit is tested on both sides, and with an end date in the past.
3. A symbol of 7,900 made-up bars is read whole. Its trades in the latest part equal those of a hand-made whole read, and a change between two pages refuses it.
4. Without the option, a run gives the same symbols as before.

**Reviewer checks:** is a stopped symbol recognised only by dates up to the run's end? Can a company be counted twice?

---

## 8. Phase B9: dividends in the return

**Files to read first:** `backtest_facts.rs`, `run.rs` (`describe_trade`, `tally_of`, `buy_and_hold`), and in `eod_data.rs` the part that adds up dividends of one date.

**Design**

- `TradeRulesV1` gets `include_dividends: Option<bool>`, off at first (E7), so that old strategies give old results.
- `BacktestSymbolFacts` hands over the date **and** the cash of each dividend. Several on one date are added.
- **Who gets it:** the existing rule of `describe_trade`: `entry_date < effective_date <= exit_date`.
- **Basis:** the cash is per share as traded on the day before the ex-date, and the trade is on adjusted prices. So:

```text
before        = the last bar before the effective date
adjusted_cash = cash_amount * adjusted_close(before) / raw_close(before)
return_pct    = ((sell + sum of adjusted_cash) / buy - 1) * 100
```

  `buy` and `sell` are those of `gain_between`, after costs.
- When the raw bar of that day or the amount is missing, the dividend is not added, the trade keeps its mark, and the result counts it.
- Calculated in `run.rs` after the simulator, before the tally. Stops and targets do not see dividends.
- `TradeV1` gets `dividend_cash`. Buy and hold of a symbol gets its dividends by the same rule.
- Baseline 2 stays on prices. With dividends on, the window shows beside it the run's average return **without** dividends, so that like is compared with like.
- **Label:** "Adjusted prices (Split + Bonus + Demerger + Rights). Dividends included as cash, before tax." With the option off, the label is the one of today.
- On built bars and intraday, dividends are not added.

**Done when**

1. By hand: one dividend; two on one date; one on the entry date (not received) and one on the exit date (received); a split between the dividend and today, which the basis rule must get right.
2. A missing raw bar and a missing amount are counted and not added.
3. With the option off, every number of a run is as before.
4. The adjusted store still leaves dividends out, and no price changes.

**Reviewer checks:** is a dividend counted twice, in the price and as cash? Are raw and adjusted prices mixed anywhere but in the ratio above?

---

## 9. Phase B5: intraday, same-day trades

**Files to read first:** `src-tauri-shell/src/database/intraday_scan.rs` (`run_intraday_scan`, `read_bars`, `scan_symbol`, `History::new`, `price_change_between`), `intraday_history.rs` (`read_intraday_history_with`, `IntradayHistoryInput`), `intraday_time.rs` (`trading_day`, `TimeFrame`, `SessionHours`), `src/features/backtester/tradeMarks.ts`, `openIntradayMatch.ts`.

**A correction to the first plan.** It says that every position exits at the open of the day's last bar. Which stored bar is the last one is known only afterwards, on a day that ends early or has missing data. So the exit follows a clock time that is known before the day begins (E8).

**Request:** `time_frame: Option<String>`; missing means daily. `square_off_minute: Option<u32>`, minutes after midnight on the market's clock, needed for intraday. Allowed are 1 minute to 4 hours, as in `Plan::new`. Only explicit targets, no exchange universe. Refuse with intraday: patterns, dividends and the turnover filter.

**Reading**

- A second source beside `DatabaseBacktestSource`, which reads pages of at most 4,096 bars through `next_before`, oldest first at the end. At most the latest 200,000 bars of a symbol, with the cut reported.
- Prices are whole numbers with a scale, as in `History::new`. `NativeBar.date` holds the trading day of `trading_day`, not the calendar date in UTC.
- `bar_months_not_current` above 0 refuses the symbol, with the Scanner's words about Rebuild bars.
- No stored intraday data: the status "no bars".

**Flags.** Cut the bars into parts at each date with a corporate action whose factor is not 1, and calculate the flags of each part alone, warm-up included. Inside a part, the bars of earlier days warm the indicators up, as on the chart.

**Trades.** `simulator.rs` is not changed. Call it for each trading day on that day's bars only:

- A signal on a bar that ends at or after the square-off time gives no entry; count it.
- On the first bar that ends at or after the square-off time, set the exit flag. The position leaves at the open of the next bar, with the new reason `day-end`. A stop or target can still come first.
- No bar after it, or only bars without a range: the position could not be closed on that day. It is not counted in the figures, and the result shows the number of such trades and their value at the day's last close.
- A signal on the last bar of a day never becomes an entry on the next day.

**Answer.** `TradeV1` gets optional signal, entry and exit times in UTC microseconds. Raw prices beside the trades, buy and hold and baseline 2 are left out. **Label:** "Intraday prices, not adjusted. Every trade ends on its day." Write down how much memory a trade now needs at the limit of 1,000,000.

**Window.** Time frame and "Square off at" in the Run section, default as in E8. Dates in the trade list get their time on the market's clock. `tradeMarks` accepts an intraday run only on a chart of the same symbol and time frame, and finds the bar by its start time, the way `openIntradayMatch.ts` does.

**Done when**

1. By hand: entry and signal exit in one day; the exit at the square-off time; a stop before it; a signal too late; a day that ends before the square-off time; a last bar without a range.
2. No trade has its entry and exit on different trading days, on made-up bars of 60 days.
3. A split between two days: flags after it do not use bars from before it.
4. Cutting the history on 12 points changes no earlier closed trade, also when the cut is inside a day.
5. A symbol of more than 4,096 bars is read whole and in order.
6. A daily request gives the same answer as before this phase.
7. Marks stand on the right 5-minute bars, and another time frame draws nothing and says why.

**Reviewer checks:** does any decision depend on knowing which stored bar is the day's last? Is a price from before a corporate action ever compared with one after it?

---

## 10. Phase B6: saved runs

**Files to read first:** `src-tauri-shell/src/database/pattern_scan_cache.rs` as the model for a file beside the database, `storage_paths.rs`, `job.rs` (`KeptRun`, `BacktestState`), `strategyStore.ts`.

**Design**

- **File:** `<database>/backtests/backtest_runs.sqlite`, made through `storage_paths`. Not in `cache/`, because that folder may be deleted at any time. It is made at the first save.
- **Rule 12** of the first plan stays: the engine still only reads the database and the prices. This file is written by the save, rename and delete commands alone, never by a run.
- **Unlike the cache,** a file that is damaged, or newer than the application, is never emptied or replaced. The window says what is wrong and leaves it.
- **Tables:** `meta` (schema version), `runs` (id, name, note, saved at, scope text, engine version, last price date, request, end event), `run_symbols` (run, place, exchange, symbol, result), `run_trades` (run, place, symbol, trade). Requests and results are JSON text with their contract version, so that later fields can be added.
- **Commands:** save, list, open, rename and delete a saved run; pages of its symbols and trades. Each checks the expected database path, as the cache does. One save is one transaction.
- **Keep what is needed:** `KeptRun` also holds the admitted request, the list of symbols and the end event.
- **Limit:** 200,000 trades (E9). The figures count all trades; the saved run says that its list was cut. A cancelled run cannot be saved.
- **Window:** "Save run" with a name, and a list of saved runs with Open, Rename and Delete. Delete asks first. An opened run is marked "Saved on …, prices up to …" and says when the database now holds newer prices. "Load its strategy" puts the request's strategy into the form as an unsaved one, where that is possible.
- Decision D7 of the first plan ends here for saved runs. A run that is not saved is still let go when the window closes.

**Done when**

1. A run that is saved, closed and opened again shows the same figures, symbols, trades and labels, for a daily, a list, a dividend and an intraday run.
2. A second database has its own saved runs.
3. A damaged and a newer file are left byte for byte as they were, with a message.
4. A failure in the middle of a save leaves no half run.
5. Deleting one run leaves the others. `market-data.sqlite3` and the price files are unchanged after all of this.
6. A run of 250,000 made-up trades saves 200,000 and says so.

**Reviewer checks:** can any path of the code delete saved runs without the user? Does anything write into the main database?

### Timings and test databases, for all phases

- Tests use the existing helpers for made-up databases.
- Timings with real data need a copy: `market-data.sqlite3`, `eod_data\NSE` and `eod_adjusted\NSE` in `tmp\fixtures\backtester-timing\`, copied with their file times, with an empty file `DISPOSABLE_SCAN_TIMING_COPY` in it. Follow `scan_worker_timing_on_marked_copy` in `native_scanner/tests.rs`: an ignored test that refuses a folder without that file. Close the application before copying, or ask the owner to.
- Check the free space first. If the copy cannot be made, report the timing as incomplete and go on; for the limit of B4, then use made-up bars and say so.
- Leave the copy where it is and name it in the report. The owner deletes it.

---

## 11. The change record and its progress table

One file for the whole run: `docs/changes/<date>_IST_BACKTESTER_B3_TO_B9.md`. It is also the place from which an interrupted run goes on.

| Phase | State | Commit | Backup | Tests run, with result | Left open |
|---|---|---|---|---|---|
| B3 | not started | | | | |
| B4 | not started | | | | |
| B7 | not started | | | | |
| B8 | not started | | | | |
| B9 | not started | | | | |
| B5 | not started | | | | |
| B6 | not started | | | | |

States: not started, in work, done, done with a gap. Below the table, for each phase: what was built, tests that were changed and why, measured numbers, and what was settled beyond the words of this plan.

## 12. Documents to update at the end

- `HANDOFF.md`: one entry at the top, with resume point, affected paths, backups, checks and what remains.
- `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md`: the Backtester section. Its first "Next" item, the signal marks of pull request 408, is merged since 26 December 2026; take it out.
- `ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md`: "Backtester engine", the design as it is now.
- `FEATURE_STATUS_MATRIX_EOD_CHARTING_PLATFORM.md` and `FILE_INVENTORY.md`: the new parts and files.
- The status line of the first plan and of this one.

## 13. Checks in the application, for the owner

After a rebuild. An agent lists them in its report and does not mark them as passed.

1. Run a strategy on a watchlist with NSE and BSE symbols. Check the words of 4.5 and both baselines.
2. Run it on NSE with the first series. The window stays usable, and Cancel works.
3. Use a bullish pattern as the entry on one symbol, and compare two entries with the Scanner's history.
4. Use `atr`, `macd` and `supertrend` in a formula, and compare one signal of each with the chart.
5. Run NSE with stopped shares included. Trades with "stopped trading" show.
6. Switch dividends on for a share that pays them, and check one trade by hand.
7. Run 5-minute bars on a symbol with intraday data. No trade stays open overnight, and the arrows stand on the right bars.
8. Save a run, restart the application, open the run and delete it.
9. Run an old saved strategy on one symbol. Its figures are those from before this work, except for symbols with more than 5,000 bars.

## 14. Risks

| Risk | What guards against it |
|---|---|
| One long run hides an early mistake | A gate, tests and a commit after each phase |
| The Scanner changes through shared code | New language parts only on request; its fixtures must pass unchanged |
| Memory on a 12 GB computer | 600 MB limit for the table, pages instead of lists, measured peak |
| Good results from today's list of shares | Warnings, both baselines, stopped symbols in B8 |
| Last price of a stopped share cannot be had | Its count, its profit, and the total if it were worthless |
| Dividends counted twice | The adjusted basis leaves them out; test with a split in between |
| The day's last bar known too early | The square-off time |
| Longer history changes old results | Only for symbols with more than 5,000 bars; stated in check 9 |
| Other work in the project folder at the same time | The agent works in the main folder. Do not switch its branch while it runs |

**To undo:** each phase is a commit of its own on `antigravity/backtester-b3-b9`. Nothing reaches `main` before the owner merges it. No price file and no table of the main database changes its format.
