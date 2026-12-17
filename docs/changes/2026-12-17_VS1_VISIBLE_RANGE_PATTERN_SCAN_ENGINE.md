# VS1: visible-range pattern scan engine (17 December 2026 IST)

## Status

**Merged on `main @ 2b50155`** (PR #261, 17 December 2026 IST). Implemented on branch `claude/item3-visible-scan-design` (cut from `origin/main @ 7ac085b`). Item 3, stage 1 of 3, owner-approved ("Approve, start VS1", 17 December 2026). The owner chose the recommended options:
- a new swing-shape engine;
- TypeScript only;
- the 12 scanner ids below;
- strictly non-overlapping patterns by default, with nesting optional.

This stage is the engine only: no UI, no Rust. The agent ran no tests or builds.

## Why

The detectors each look back a fixed number of bars from one end bar, and the toolbar draws one best pattern in full with the rest as outlines. The owner wants a Google-style view: several non-overlapping patterns across the visible chart, each at its natural size.

## Change

New `src/features/chartPatterns/visibleScan.ts` (pure functions):

- **Swings** (`visibleScanSwingScales`): the Auto Draw zigzag (`autoDraw/engine.ts`) over the visible range, clamped to 60-800 bars by `resolveAutoDrawRange`. It runs at up to three sizes: the smallest ATR multiplier with at most 8, 16 and 30 confirmed swings, with duplicates removed.
- **Shapes** (`findVisibleScanCandidates`), from runs of alternating swings:
  - **Double / Triple Top and Bottom:**
    - a lead-in swing, then 2 or 3 extremes within 20% of the pattern height;
    - neckline at the inner peak (W) or trough (M) that a breakout must close through;
    - at least 2 ATR tall;
    - the lead-in starts beyond or near the neckline.
  - **Head & Shoulders and Inverse:**
    - a lead-in swing, then LS, N1, Head, N2, RS;
    - the head beats both shoulders by 15% of the height;
    - shoulders within 35% of each other, and neckline tilt within 35%;
    - the lead-in lies beyond the neckline.
  - **Ascending / Descending / Symmetrical Triangle, Rising / Falling Wedge, Rectangle:**
    - 4-8 swings, with least-squares lines through the highs and through the lows (every swing within 0.5 ATR of its line);
    - closes inside the lines within 0.5 ATR, at least 10 bars, and at least 2 ATR tall at the start;
    - a line is "flat" if it moves at most 0.5 ATR over the pattern;
    - triangles and wedges must narrow to 75% or less of their starting gap;
    - the longest fitting run from each swing is taken.
- **Status** (from bars after the last pattern swing, up to one pattern length and never past the visible range):
  - completed on a close through the trigger;
  - rejected by a close beyond the invalidation, or by a break to the wrong side for a directional triangle or wedge;
  - otherwise developing, while the range ends within one pattern length.
- **Results:** each candidate becomes a normal `ScannerResult` (source `EODChartPatternVisibleScan_v1`):
  - existing geometry families, so the overlay, the WM01 filled W/M, the Head & Shoulders tool and Keep as drawing work unchanged;
  - scored by `enrichChartPatternResults` and staged by `enrichPatternLifecycles`, both on the bars up to the range end only.
- **Selection** (`selectVisibleScanPatterns`):
  - best quality first, then the longer pattern, then the earlier one;
  - a pattern whose first-to-last-pivot span overlaps a chosen one is dropped, unless `allowNested` is set and one lies wholly inside the other;
  - at most 8 by default; optional `minQuality` and `scannerIds`.
- **Entry point:** `scanVisibleChartPatterns(target, bars, viewport, options)`.

Scanner ids: `chart_double_top`, `chart_double_bottom`, `chart_triple_top`, `chart_triple_bottom`, `chart_head_shoulders`, `chart_inverse_head_shoulders`, `chart_ascending_triangle`, `chart_descending_triangle`, `chart_symmetrical_triangle`, `chart_rising_wedge_top`, `chart_falling_wedge_bottom`, `chart_rectangle_range`.

## Real data (read-only prototype, the same rules)

TCS daily, the last 250 bars to 16 Dec 2026: 13 candidates at ATR × 6, 3 and 2. They include:
- Double Bottom, 1 Jul and 29 Sep, neckline 2,495, completed 21 Oct (also found as developing when the range ends on 19 Oct);
- Falling Wedges in Jan-Feb and Feb-May;
- Symmetrical Triangles;
- a Double Top in April;
- recent Rising Wedges.

INFY, same range: the Jul-Sep Double Bottom (broke out 7 Dec), a Rectangle, an Ascending Triangle, and a Jan-Feb Falling Wedge.

## Tests

New `src/features/chartPatterns/__tests__/visibleScanVS1.test.ts`:
- the swing sizes on TCS;
- the TCS W as a candidate and as a chosen result, completed 21 Oct, with WM01 W anchors;
- causality: developing when the range ends on 19 Oct;
- whole-chart results are non-overlapping, scored and within the limit;
- the selection rules;
- null for too few bars or a flat range.

## Not in this stage

- **VS2:** the toolbar mode "Visible range (auto size)", with every chosen pattern drawn in full, the pattern list and Keep as drawing.
- **VS3:** on-screen tuning of the thresholds.

## Backup

`backups/pre_opencode_changes_20261217_145945_VS1_visible_scan` (`HANDOFF.md`, `NEXT_THREAD_PROMPT`; the engine and test are new files).
