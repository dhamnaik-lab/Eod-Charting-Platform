# VS3: on-screen check of WM01, MW01 and VS2, and four fixes (17 December 2026 IST)

## Status

**Merged on `main @ cc3be20`** (PR #263, 17 December 2026 IST). Implemented on branch `claude/vs3-visible-scan-tuning` (cut from `origin/main @ 4083b5f`). Item 3, stage 3 of 3. Owner-approved ("Fix all four", 17 December 2026). TypeScript only. The agent ran no tests or builds.

## On-screen check

Agent via computer use, owner-requested, on the portable build made from `main @ 4083b5f` (17 December 2026, about 16:25 IST), TCS and INFY daily.

Working:
- **MW01:** TCS in History mode reports "Rising Wedge (Top), 2026-12-16, Q74, Developing 3.9%", with lines from 8 Oct and a breakdown trigger of 2,462.63.
- **VS2 on TCS (316 bars):** 2 patterns, both drawn in full: the Double Bottom (L1 1 Jul, N 30 Jul, L2 29 Sep, breakout 21 Oct, Q78, Retest) and a Rising Wedge of Oct 2025 to Feb 2026.
- **VS2 on INFY:** 2 Symmetrical Triangles at 126 bars. At 213 bars: a Falling Wedge, the Jul-Sep Double Bottom and a failed Triple Top.
- **Auto on:** zooming to 151 bars rescanned by itself.
- **WM01:** the W/M shapes and badges appear.

Problems found:
1. The W/M fill was drawn solid and hid the candles. The Head & Shoulders and XABCD tools had the same fault: all three set the fill colour but never applied the fill's opacity.
2. In Visible range mode a failed Triple Top was drawn inside the INFY W. Overlap was judged from the first to the last pivot, but a pattern is drawn from its lead-in to its breakout.
3. The W/M start point could sit far before L1 (the INFY W started at the April high).
4. Level labels showed 4 decimals ("Breakout 1101.5667").

## Fixes

1. **Fill opacity** (`Renderer.ts`): `drawReversalShapePattern`, `drawHeadAndShouldersPattern` and `drawXABCDPattern` now multiply `ctx.globalAlpha` by the fill's opacity while filling, then restore it. The default is 10% for W/M and Head & Shoulders, and 12% for XABCD. Existing kept Head & Shoulders and XABCD drawings therefore become translucent, as their style settings always said.
2. **Overlap by drawn span** (`visibleScan.ts`): each candidate carries `spanStart` / `spanEnd` (lead-in to breakout bar, or the range end while developing), and selection uses that span. `bodyStart` / `bodyEnd` still describe the pivots.
3. **W/M start** (`ChartCanvas.tsx` inline, and `buildReversalShapeAnchors` in `patternToDrawings.ts`): the start is the highest high (W) or lowest low (M) in at most half the gap between the first two pivots before L1 (at least 1 bar). It was the whole gap. The TCS W now starts at the 2 Jun 2026 high (2,457.4), not the 21 Apr high.
4. **Labels** (`ChartCanvas.tsx`): level labels show at most two decimals.

## Tests

- `reversalShapeWM01.test.ts`: the new start anchors (synthetic and TCS), and the renderer fill drawn at alpha 0.1 with the alpha restored.
- `visibleScanVS1.test.ts`: the drawn span of the TCS W, and no chosen pattern starting before the previous one's breakout.

## Not fixed here

A pattern label near the top of the chart can overlap the price header.

## State restored after the check

Mode back to History (study), Auto-recognize off, Sensitivity Aggressive, TCS overlays cleared. The INFY tab's zoom was left at 151 bars (it was 126).

## Backup

`backups/pre_opencode_changes_20261217_162904_VS3_visible_scan_tuning` (inside the worktree).
