# The built application starts again — 24 December 2026 IST

Branch `claude/frosty-chebyshev-cc7ab7`, from `main @ 5bc5bc5d`. In a pull request of its own, not merged when this was written. One rule in the build settings and one test case. No application code changed.

## What was wrong

A production build of `main` since [PR #351](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/351) (`39f4f621`) stayed on "Starting EOD Chart / Loading the app…". The console said `ReferenceError: Cannot access 'Hg' before initialization`. The portable build of 24 December 2026, 16:56, holds the same faulty files. This was found when the fault was reported; that build was not started for this record.

## Cause

- The build puts the code into several files. `feature-chart-analysis` and `feature-chart-core` need each other, and analysis runs first.
- `src/indicators/catalog.ts` (analysis) calls `src/features/alerts/indicatorAlertContracts.ts` while it loads.
- No rule said where `indicatorAlertContracts.ts` belongs, so the build tool chose. Before PR #351 it chose analysis (found by building the merges in between). Since then it chose core, which has not run yet at that moment.
- The likely trigger is a new import in `src/features/charts/chartInstrumentCompareController.ts`. This is not proven.
- Typecheck and Vitest do not use the built files, so they did not see it.

## What changed

- `vite.config.mts`: `indicatorAlertContracts.ts` now always goes into `feature-chart-analysis`.
- `src/engine/__tests__/ViteChartChunkPartition.test.ts`: one case for this rule.

The two files still need each other, so Vite still prints its "Circular chunk" warning, as before. In the new build, analysis uses two things from core, and only later, when a function is called. Not while it loads.

## Checks, on Windows

- Chunk test: 1 of 15 failed before the rule, as expected. PASS with the rule (15 tests).
- `npm run typecheck:renderer`: PASS.
- `npx vite build` without the rule, opened in a browser from 127.0.0.1: stays on the start screen, with the ReferenceError.
- `npx vite build` with the rule, opened in the same way: the chart screen appears, the Indicators list opens, the console is empty. The 21 script files named in the start file, among them the Scanner and Alerts windows, load without an error.
- Not run: the whole renderer suite, Rust checks (no Rust file changed), the desktop application, a portable build.

## Remaining

The portable build must be made again after the merge. The one of 24 December 2026, 16:56, holds the faulty files.

## Proposed, not built: a check for this kind of fault

After the build step in `.github/workflows/renderer-ci.yml`, a small script (about 20 lines, no new dependency) loads the built start file in Node.

- If a file stops with an error before the start file itself runs, the check fails.
- A good build gets as far as the start file, which then stops because Node has no screen. The script accepts only that.

A trial outside the project took under one second for each build. It showed the same ReferenceError for the faulty build, and none for the repaired one.

Limits: it checks only that the files load in the right order. It does not open windows or draw a chart. It would also fail if one of the other files needs the screen while it loads. None does today.

## Files

- `vite.config.mts`, `src/engine/__tests__/ViteChartChunkPartition.test.ts`, `HANDOFF.md`, this record

Backup, in the worktree `.claude/worktrees/scanner-target-symbols-ui-1648bc/backups`: `pre_opencode_changes_20261224_180502_chart-chunk-order-fix`.
