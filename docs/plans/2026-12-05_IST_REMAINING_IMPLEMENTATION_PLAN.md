# Remaining implementation plan, model by model (5 December 2026, IST)

Owner request: finish the remaining work in as few runs as possible before credits run out, with the model for each step. Waves 1 to 8 are merged (`main` `e5092f3`, PR #177). Item details stay in the [waves plan](2026-12-03_IST_AUDIT_FIX_WAVES_PLAN.md) and the [remaining-work plan](2026-12-04_IST_REMAINING_WORK_AND_MODEL_PLAN.md); this file sets the final order, the batching and what to cut.

Kiro cannot measure credit use. Picker multipliers: `claude-sonnet-5.5` 1.3x, `claude-opus-5.5` 2.0x. Opus is used only for risk-area code (price files, locks, Corporate Actions writes, database lifecycle, recovery) and for designs.

## Rules for every bound

1. One new chat per bound, started from this file; do not reload older history.
2. One owner-approved scope message at the start; Kiro then works through the bound without stopping, except where a step writes to a database or is marked STOP.
3. One portable rebuild per bound, done by Kiro, after all code in the bound passes; Kiro runs the desktop checks itself on `New Database`.
4. One PR per bound (two only if a risk-area change must merge alone). Kiro merges with `gh` after CI passes, on the owner's standing yes for that bound.
5. Model switch: before a step whose Model differs from the current one, Kiro asks the owner to switch in one line and waits.
6. If memory is under 2 GB, Kiro does not start a Rust build; it waits or stops and reports.

## Bound A: small fixes and checks (one chat, one rebuild, one PR)

| Step | Work | Model | Effort |
|---|---|---|---|
| A1 | Read-only map of A2 to A8 on `main`; one scope message for the owner | `claude-sonnet-5.5` | Medium |
| A2 | Closing the Download Bhavcopy window stops the running download (renderer calls the existing cancel) | `claude-sonnet-5.5` | High |
| A3 | Portable build leaves `src-tauri-shell/Cargo.toml` line endings unchanged (build script restores CRLF) | `claude-sonnet-5.5` | Medium |
| A4 | Flaky `CANONICAL_PRICE_STORE_BUSY` quote tests (three `nsr7_` tests): isolate the shared test scope so CI is stable | `claude-opus-5.5` | High |
| A5 | Missing holidays 2026-09-14, 10-02, 10-20, 11-10, 11-24: check official NSE/BSE calendars; add the confirmed ones through the existing holiday import (write step, named first) | `claude-sonnet-5.5` | Medium |
| A6 | Read-only: count the 409 pending Rights that the 7-day previous-close limit blocks; NSE corporate-action HTTP 403 and BSE "Invalid HTTP header" causes; "68 existing, 0 imported" repair result. Report only; any fix goes to Bound C | `claude-sonnet-5.5` | Medium |
| A7 | Tests, rustfmt, full Vitest, PR, CI | `claude-sonnet-5.5` | Medium |
| A8 | Kiro rebuild and desktop checks: close-window cancel, a normal download, the Wave 7 gaps (scanner settings re-read, "Saved layout" warning, high over 21x low on Log); merge | `claude-sonnet-5.5` | Medium |

**Status (5 December 2026, 09:45 IST):** A1 to A8 done in [PR #179](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/179); A5 needed no write (both databases already hold the five holidays); A6 findings are in the [Bound A record](../changes/2026-12-05_0150_IST_BOUND_A_SMALL_FIXES.md). A8: close-window cancel and the `Cargo.toml` fix are confirmed on the rebuild. Not run in A8: a download that imports new rows, and the three Wave 7 gaps (left open).

The `zip` 0.6.6 advisories stay as they are (unused paths); recorded, no work.

## Bound B: `EOD DATABASE` duplicate-date repair (owner decision first)

**Status (5 December 2026, 18:40 IST): done.** Owner kept `EOD DATABASE` and approved W1 to W4. B1 plan ([plan file](2026-12-05_IST_BOUND_B_DUPLICATE_DATE_REPAIR_PLAN.md)) and B3 code (`63ed83e`, tests PASS, rebuilt) are done. B4 ran: Apply on a copy, then on `EOD DATABASE` (89 files, 6,107 rows removed, repeated dates 0, backup `backups/pre_boundB_eod_dedupe_20261205_133331_IST`); Manual Import check PASS; [PR #181](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/181) merged at `2599f7a`. [Record](../changes/2026-12-05_1320_IST_BOUND_B_DUPLICATE_DATE_REPAIR.md). Next: Bound C.

The owner plans a fresh database after all fixes. If `EOD DATABASE` will be replaced, **skip Bound B** and save the most Opus credits. If it will be kept:

| Step | Work | Model | Effort |
|---|---|---|---|
| B1 | Read-only plan: the 89 NSE files, the 6,107 duplicate dates, which row to keep, backup and rollback | `claude-opus-5.5` | High |
| B2 | STOP: owner approves the plan, naming every write | owner | |
| B3 | Repair code and tests | `claude-opus-5.5` | High |
| B4 | Kiro rebuild; run on a copy, then on `EOD DATABASE` after a yes; counts before and after; PR and merge | `claude-sonnet-5.5` | Medium |

## Bound C: data-safety "Later" items (one chat, two PRs, one rebuild)

| Step | Work | Model | Effort |
|---|---|---|---|
| C1 | One short design note for E-05, B-07 and H-02 (scope, risks, tests); STOP for one owner yes | `claude-opus-5.5` | High |
| C2 | E-05: JavaScript and alert scans stay bound to the database they started on | `claude-sonnet-5.5` | High |
| C3 | B-07: revoke an approved corporate action (reverse its adjustment records; raw `.eod` files untouched) | `claude-opus-5.5` | High |
| C4 | H-02: move the slow synchronous commands named in the audit off the main thread | `claude-opus-5.5` | High |
| C5 | Fixes found by A6, if small | `claude-sonnet-5.5` | High |
| C6 | Tests, PRs (C3 alone; C2+C4+C5 together), Kiro rebuild, desktop checks (revoke on `New Database`), merge | `claude-sonnet-5.5` | Medium |

**Status (6 December 2026, 11:50 IST): done.** C1 design note ([Bound C design note](2026-12-05_IST_BOUND_C_DESIGN_NOTE.md)), C2+C4 ([PR #182](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/182), merged at `3599f8f`, CI 9/9 PASS), and C3 ([PR #183](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/183), merged at `c824880`, CI 9/9 PASS) are merged on `main` after owner-confirmed desktop acceptance on combined build `20261205.161358`. Next: optional Bound D (or stop here — all data-safety work is complete).

## Bound D: lighter "Later" items (one chat, one PR, one rebuild)

| Step | Work | Model | Effort |
|---|---|---|---|
| D1 | D-01 renderer cache limit; E-08 reload only visible tabs after a database change | `claude-sonnet-5.5` | High |
| D2 | C-07 long date ranges in windows; C-04 special trading sessions from a saved source | `claude-sonnet-5.5` | High |
| D3 | L-03 remove retired code and fix clippy findings (no behaviour change) | `claude-sonnet-5.5` | Medium |
| D4 | Replace unmaintained or unsound crates from the advisory report where a drop-in exists | `claude-sonnet-5.5` | High |
| D5 | Tests, PR, Kiro rebuild, desktop checks, merge | `claude-sonnet-5.5` | Medium |

**Status (6 December 2026, 13:50 IST): D1, D2, D3 implemented, rebuilt (`20261206.131105`, SHA-256 `20E915D4...840F4`), and desktop-verified on `fix/boundd-cache-tabs-calendar-cleanup-20261206` (uncommitted); D4 blocked on local crates.io TLS (`SEC_E_UNTRUSTED_ROOT`).** Checks PASS: `typecheck:renderer`, focused Vitest 30 files / 217 tests (1 skipped), `rustfmt --edition 2021 --check` (34 files), shared Cargo `check` (0 warnings), focused Rust tests 119 passed / 0 failed (1 ignored) + 16/16 zero-warning rerun, release portable build (0 warnings), and isolated WebView2 CDP desktop smoke (`C-04` CRUD/validation + `E-08` visible-tab reload and lazy hidden-tab refresh, 0 errors). Remaining: optional D4 `Cargo.lock` update, commit, PR, CI, and merge.

## Cut list (not in this plan; decide later)

| Item | Why it is cut |
|---|---|
| L-01 split very large modules | Large, risky churn with no change the owner sees |
| D-04 adjusted scanning | A new feature; the "Raw prices" label covers the audit finding |
| Non-audit work (multi-chart layout, PERF-01, WP-05 alerts, RENDER, DEP-02D/E, IEOD, BSE Phase 2c, DIST-01, native scanner retirement, Corporate Actions window redesign) | Each is its own project; pick at most one after Bound D |

## Order and budget

| Order | Bound | Opus steps | Sonnet steps | Rebuilds |
|---|---|---|---|---|
| 1 | A | 1 | 7 | 1 |
| 2 | B (only if `EOD DATABASE` is kept) | 2 | 1 | 1 |
| 3 | C | 3 | 3 | 1 |
| 4 | D | 0 | 5 | 1 |

If credits run short, stop after Bound A and Bound C: together they close the remaining data-safety work. Bound D is quality and speed work.

## Start prompt for a new chat

Project root: `E:\TA Projects\EOD Charting Platform`. Read `AGENTS.md`. Run `git fetch origin` and update local `main`. Open `docs/plans/2026-12-05_IST_REMAINING_IMPLEMENTATION_PLAN.md` and run Bound D from step D1. Follow "Rules for every bound". After a read-only map of D1 to D5, give one scope message and wait for my yes.
