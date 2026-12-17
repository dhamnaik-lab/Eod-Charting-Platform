# MW01: medium Rising / Falling Wedge pass (17 December 2026 IST)

## Status

**Merged on `main @ 7ac085b`** (PR #260, 17 December 2026 IST). Implemented on branch `claude/mw01-medium-wedge` (cut from `origin/main @ c93fa35`). Owner-approved design ("Approve, implement", 17 December 2026). TypeScript and Rust together. The agent ran `rustfmt --check` only; the owner runs the chained command.

## Finding (read-only investigation)

The owner hand-drew a Rising Wedge on TCS daily: an upper line through the Aug, late-Oct and Dec 2026 highs, and a lower line from the Oct low through the early-Dec low. With Rising Wedge (Top) ticked, the scan did not report it.

- `latestWedgeSetup` (TypeScript) and `latest_wedge_setup` (Rust) only ever looked at the 17 bars before the latest bar. The wedge is about 47-90 bars, so no detection date could see it.
- Replay on the real bars, inside the 17-bar window:
  - 1-15 Dec: rejected by the range-contraction rule (ratio > 0.75);
  - 16 Dec: rejected because the two pivot lines rise at the same pace (about 11.4 per bar).
- The owner's lower line (8 Oct → 3 Dec) has the 19-20 Nov lows and closes 1-3% below it. A line under the lows (8 Oct → 20 Nov) contains every bar.

## Change

`latestWedgeSetup` now returns the short pass's result, or else a new medium pass's result. Every short-pass wedge is unchanged.

Medium pass (`evalMediumWedgeSetup` in `setups.ts`; `eval_medium_wedge_setup` in `chart_patterns.rs`):
- **Window:** 31-160 bars before the latest bar. A window starts at a bar whose low (rising) or high (falling) no later bar in the window goes beyond. Windows are tried longest first.
- **Rising lines:**
  - lower line: from the start low, with the least slope that keeps every later low on or above it;
  - upper line: into the window's highest high, with the least slope that keeps every earlier high on or below it.
- **Falling lines:** the mirror image (upper line from the start high, lower line into the lowest low).
- **Rules:**
  - both lines rise (fall), and the lower (upper) line is steeper;
  - each line spans at least 30 bars;
  - the gap on the last base bar is at most 60% of the gap at the start;
  - the lines meet within 1.5 window lengths ahead. The approved design said one window length; the TCS wedge's apex is 1.32 lengths ahead.
- **Levels:** the lines' values on the latest bar, rounded to 4 places. A close below the lower line (above the upper line) completes the wedge; a close inside is "developing" through the existing developing path.
- **Geometry:** `buildWedgeGeometry` / `build_wedge_geometry` draw the two lines from their first touch to the latest bar.
- **Constants:** `MEDIUM_WEDGE_*` in `constants.ts` and `chart_patterns.rs`.

## Real data

TCS daily (`src/features/autoDraw/fixtures/tcsDailyAD1.v1.json`, to 16 Dec 2026):
- Rising Wedge from 8 Oct 2026 (47 bars);
- upper line 23 Oct (2,625) → 9 Dec (2,743), 2,761.44 on 16 Dec;
- lower line 8 Oct (2,060) → 20 Nov (2,317), 2,462.63 on 16 Dec;
- gap ratio 0.575;
- close 2,562.1, so developing, with a breakdown trigger of 2,462.63.

## Tests

- New `src/features/chartPatterns/__tests__/mediumWedgeMW01.test.ts`:
  - the TCS developing Rising Wedge (setup, levels, lines, developing result);
  - TCS plus a synthetic 17 Dec breakdown bar (close 2,440): completed, breakout 2,471.2;
  - the mirrored bars give the Falling Wedge, developing and completed;
  - a parallel rising channel gives no wedge.
- New Rust `native_scanner::parity::mw01_medium_wedge_matches_typescript_parity` checks the same completed cases.
- The 50-pattern parity fixtures are unaffected: their wedge scenarios have 18 bars or fewer.

## Checks run by the agent

`rustfmt --edition 2021 --check src-tauri-shell/src/native_scanner/chart_patterns.rs src-tauri-shell/src/native_scanner/parity.rs`: PASS.

## Risks

- More wedges overall. A read-only replay over the last 500 bars found 3-33 distinct medium setups per symbol and direction (TCS, INFY, RELIANCE). The overlap filter and quality score still apply.
- The detected lower line runs under the November lows, not through the owner's 3 Dec touch.

## Backup

`backups/pre_opencode_changes_20261217_135856_MW01_medium_wedge` (inside the worktree).
