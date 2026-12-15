# Live-Test Fixes: Daily Scan and Scanner Layout (15 December 2026 IST)

- **Working tree:** `.claude\worktrees\new-session-52fbd1`, on `fix/scanner-target-symbols-and-ui-polish`, on top of local commit `b6785ca` (not pushed). Uncommitted at the time of writing.
- **Why:** the portable build of `b6785ca` (SHA-256 `FA5841B1...23EA`) was driven by hand against the real database on 34 watchlists (893 symbols). The features worked; these problems were found.
- **Scope:** renderer only. No Rust change.
- **Not touched:** `eod_data/`, `eod_adjusted/`, the core database schema, `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `ChartCanvas.tsx`, `Cargo.toml`, `Cargo.lock`, `build-info.json`.
- **Pre-edit backup:** `backups/pre_opencode_changes_20261215_230526_live_test_fixes`

## What the live test showed

- Daily Scan: 893 symbols in about 90 seconds, landing on the stage tiles and chart cards.
- Scan cache: a second run was served entirely from the cache; the cache check took 1,966-2,207 ms for 893 symbols.
- Pattern stage alert "Near Breakout -> Breakout": 58 triggers, saved to history.
- The earlier "rejected with 5 validation issue(s)" error did not occur.
- **Every scan ran on the TypeScript fallback** with "Native scan could not start: Adjusted EOD store is not initialized (split_bonus_demerger_rights_v1)". That is database state, fixed by Sync Adjusted EOD in Database Tools, not by code.

## Fixes

1. **Daily Scan no longer hides the native fallback notice.** The status line now carries the backend message after the summary.
2. **Daily Scan quality floor.** With no floor the run returned 2,483 setups (472 "fresh breakouts"). A new **Show** choice on the Daily section filters the dashboard: Best setups (quality 75+, the default), Balanced (55+) or Everything. The summary says how many setups were hidden. Alerts are evaluated and the scan cache is written on the full list before the floor is applied. Saved in the scanner workspace as `dailyQuality`.
3. **Run tab, Scan cache cell.** "Clear scan cache" overlapped the To Date box and the label wrapped over three lines. The label is now "Reuse unchanged" on one line and the button is a compact, full-width "Clear cache".
4. **Scanner control rows wrap instead of overflowing.** `controlsStyle` used seven fixed columns, which forced a horizontal scrollbar and clipped the last column in the floating window. It now uses `repeat(auto-fit, minmax(130px, 1fr))`. This applies to the workspace row, the Run tab controls and the Alerts section's scan controls.
5. **Progress while scoring.** The enrichment phase now reports "N of M symbols" instead of a static line for about a minute.
6. **Alert Manager rules list.** With a long alert history the rules table shrank to its header row, even maximised, so rules could not be reached. The rules list now keeps its natural height (up to 45% of the window) and the history takes the rest.
7. **Smaller items.** On the Daily section the watchlist picker has its own cell, so the Scan dropdown lines up with its neighbours. The stage-alert hint now says the Daily Scan checks these rules. The Results section scrolls as a whole, with a minimum height of 420 px for chart cards and 260 px for the table.

## Left in the user's app data by the test

- One enabled, locked alert rule, "Pattern stage: Near Breakout -> Breakout", which could not be deleted because of problem 6, and 58 alert history entries from it. While the rule is enabled the scan cache is bypassed.
- The disposable cache file `cache\pattern_scan_cache.sqlite` in the database folder.

## Not verified

- **None of these fixes has been seen on screen.** They need another portable rebuild. Layout fixes in particular are covered only by source-contract tests.
- The four ACP-07 Batch 1 patterns' drawings on a chart, and the on-chart Pattern Map, were not checked in the live test.
- The quality floor default (75) was chosen without seeing the score distribution of the 2,483 setups.

## Verification

- `npm.cmd run typecheck:renderer` — **PASS**
- `npx vitest run` (full suite) — **PASS** (336 passed | 1 skipped files; 2,564 passed | 1 skipped tests)
- `npm.cmd run build:renderer` — **PASS**
- `git diff --check` — **PASS**

## Follow-up after the second rebuild (16 December 2026 IST)

Seen on screen by the owner in build SHA-256 `A3C38B22...FFBA`, then fixed:

- **Scanner Workspace row stacked vertically** (commits `1e605e1`, `1ca4cf9`). The auto-fit grid collapsed to one column inside the workspace box. The row now takes the full width; confirmed fixed on screen in build `812514AA...D086`.
- **Pattern Map had its own Family / Direction / Priority / Status dropdowns**, separate from the Results filters with the same names (commit `1ca4cf9`). They are removed, with the "Show Map Filters" toggle. The map now draws exactly what the Results list shows after the stage tiles and Results filters. Not yet seen on screen.

Confirmed working on screen in build `812514AA...D086`: Run tab without horizontal overflow, the compact Scan cache cell, the Alerts section with both rules visible, the Results section with usable chart cards, and the Daily Scan status line carrying the native-fallback notice.

**Finding, not fixed:** on NIFTY 500 the Daily Scan hid only 30 setups at quality 75+ and still showed 454. The quality score does not separate setups, so the "Best setups" floor is ineffective until scoring is reworked.
