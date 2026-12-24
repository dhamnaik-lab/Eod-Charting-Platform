# CI checks that the built page loads — 24 December 2026 IST

Branch `claude/ci-built-page-start-check`. It starts from the branch of [PR #357](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/357), so merge #357 first. In a pull request of its own, not merged when this was written. No application code changed.

## Why

[PR #357](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/357) repaired a build that stayed on "Loading the app…", because its files ran in the wrong order ([record](2026-12-24_IST_CHART_CHUNK_START_FIX.md)). The renderer CI was green with that fault: typecheck and Vitest do not use the built files, and the build itself gave no error. This adds the check that was proposed there.

## What changed

- New `scripts/check-built-page-load.mjs`, without a new dependency. It reads the name of the start file from `dist/index.html` and loads that file in Node.
- `.github/workflows/renderer-ci.yml`: a new step "Built page loads" after "Renderer Vite build". It runs when the build succeeded, also when an earlier test failed. The build step has an `id` for this.

By hand: `npm run build:renderer`, then `node scripts/check-built-page-load.mjs`. Another build folder can be given as an argument.

## How it decides

- All other start files run before the start file itself. A good build gets that far and stops there with `document is not defined`, because Node has no screen. Only this counts as good, or a load without an error.
- Every other error fails the check and is printed with its file. A missing build folder or start file fails too.

## Limits

- It checks only that the start files load in the right order. It does not open windows, draw a chart, or load the files that come later, such as the Scanner window.
- It fails when another start file needs the screen while it loads, or when the start file stops with another error first. Neither is so today. If that changes on purpose, the rule in the script must change too.

## Checks, on Windows with Node 24

- Good build of this branch: PASS.
- Faulty build (`main @ 5bc5bc5d`, without the rule of #357): FAIL, as it should, with `Cannot access 'Hg' before initialization` in `feature-chart-core`.
- Eleven small made-up builds: two good ones pass. Nine faulty ones fail: files in the wrong order, the same fault inside the start file, a file that needs the screen too early, a missing export (short and very long file), a thrown text, no start file, no script tag, no folder.
- `npm run typecheck:renderer`: PASS.
- Not run: the new CI step on GitHub (it runs with the pull request), the whole renderer suite, Rust checks, the desktop application.

## Files

- `scripts/check-built-page-load.mjs`, `.github/workflows/renderer-ci.yml`, `FILE_INVENTORY.md`, `HANDOFF.md`, this record

Backups, in the worktree `.claude/worktrees/scanner-target-symbols-ui-1648bc/backups`: `pre_opencode_changes_20261224_181443_ci-built-page-load-check` and `pre_opencode_changes_20261224_181444_ci-built-page-load-check-docs`.
