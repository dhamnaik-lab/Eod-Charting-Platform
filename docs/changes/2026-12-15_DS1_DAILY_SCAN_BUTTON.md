# DS-1: One-Button Daily Scan (15 December 2026 IST)

- **Working tree:** `.claude\worktrees\new-session-52fbd1`, on `fix/scanner-target-symbols-and-ui-polish`, on top of local commit `b5bed2b` (not pushed). Uncommitted at the time of writing.
- **Scope:** a new **Daily** section in the Scanner with one button that scans chart patterns and checks every enabled alert rule in a single run, then lands on the stage dashboard. Renderer only; no Rust change.
- **Not touched:** `eod_data/`, `eod_adjusted/`, the core database schema, `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `ChartCanvas.tsx`, `Cargo.toml`, `Cargo.lock`, `build-info.json`. The Run tab, "Run alert scan" and the Custom Formula run behave as before.
- **Pre-edit backup:** `backups/pre_opencode_changes_20261215_203748_ds1_daily_scan`

## What the user sees

- **Daily** is the first item in the Scanner's navigation, and the section new profiles open on.
- Three choices only: **Exchange**, **Scan** (My watchlists / Whole exchange / Active chart only) and **Patterns** (All chart patterns, or one ready-made screen), then **Run Daily Scan**.
- After the run the Scanner shows the Results stage tiles and chart cards with all result filters cleared, and a one-line summary such as `Daily Scan: 1,240 symbols, 12 forming, 18 near breakout, 6 fresh breakouts, 3 alerts.`
- Alerts triggered by the run are saved as usual and announced with a toast; the Daily section then offers "View results" and "View alerts".
- The command palette has a **Daily Scan** entry that opens the Scanner on this section. It does not start the run.

## How it works

- `handleRun` takes an optional `daily` argument. With it, the same pipeline (scan, enrichment, scan cache, alert saving, database-switch guard) runs with fixed settings instead of the Run tab's controls: latest bar, developing setups on, adjusted prices, native backend requested, no To Date, 800 bars loaded, scan cache on.
- `handleDailyScan` builds the scanner list: the chosen pattern set, plus the scanners that enabled alert rules need (the same `getScannerIdsForAlertRules` the alert scan uses), so one run covers patterns and alerts including pattern stage alerts.
- The Run tab's own settings are not changed by a Daily Scan, except that result filters are reset so the list matches the stage tiles.
- `src/features/scanner/dailyScan.ts` holds the pattern-set options, the scanner selection and the summary line.
- The Daily pattern set is saved in the scanner workspace as the optional `dailyPatternSet`. The universe controls are the Scanner's existing ones, so the Daily section and the Run tab share one universe.

## Decisions and deviations from the plan

- **Default universe is unchanged.** The plan assumed watchlists by default. A new profile still starts on "Active chart only", because changing that default would also change the Run tab. The Daily section shows a hint when only the active chart will be scanned.
- **Existing profiles keep the section they last used.** Only new profiles open on Daily.
- **The command palette entry opens the section rather than starting the scan**, so the universe is visible before a potentially long run.

## Known limitations

- **Retest, Target Reached and Failed stay empty on a Daily Scan**, and the three post-breakout stage alerts do not fire, because the run is a latest-bar scan. This is DS-2.
- **The scan cache is still bypassed whenever an alert rule is enabled.** This is DS-3.
- **An "any scanner" match alert adds every scanner to the Daily Scan**, as it does for the alert scan. That can exceed the native rule limit and fall back to the slower TypeScript runner.
- **Not verified in the running app.** Coverage is unit tests and source-contract tests.
- "Whole exchange" is capped by the Run tab's Max Symbols setting (500 by default); the option label shows the cap.

## Verification

- `npm.cmd run typecheck:renderer` — **PASS**
- `npx vitest run` (full suite) — **PASS** (336 passed | 1 skipped files; 2,559 passed | 1 skipped tests), including 14 new tests in `dailyScanDS1.test.ts`
- `npm.cmd run build:renderer` — **PASS**
- `git diff --check` — **PASS**
- No Rust source changed in this slice.
