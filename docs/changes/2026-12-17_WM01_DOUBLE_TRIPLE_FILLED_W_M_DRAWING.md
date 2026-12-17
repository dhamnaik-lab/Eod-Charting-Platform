# WM01: Double / Triple Tops and Bottoms drawn as a filled W / M (17 December 2026 IST)

## Status

**Merged on `main @ 2917011`** (PR #259, 17 December 2026 IST). Implemented on branch `claude/patterns-followups-36830c` (cut from `origin/main @ c93fa35`). Owner-approved design ("Approve, implement", 17 December 2026). TypeScript only; no Rust, detection, scan-result or parity-fixture change. The agent ran no tests or builds; the owner runs the chained command.

## Finding

Owner's on-screen review: Double/Triple Tops and Bottoms drew as a faint `reversal-base` box, a dotted neckline ray and small L1/L2 text markers, unlike the Inverse Head & Shoulders on INFY, which draws as the app's filled `headAndShouldersPattern` tool.

## Change

- **Two new multi-anchor drawing kinds** (`types.ts`, `DrawingMetadata.ts`, `DrawingMultiAnchorGeometry.ts`, `DrawingStyleSchema.ts`):
  - `doubleTopBottomPattern` ("Double Top / Bottom", 5 anchors) and `tripleTopBottomPattern` ("Triple Top / Bottom", 7 anchors);
  - style slots: Pattern Lines, Neckline (dashed by default), Pattern Fill (shown, 0.10).
  - Like the Head and Shoulders tool, they are not in the drawing dock.
- **Renderer** (`drawReversalShapePattern` in `Renderer.ts`):
  - filled closed polygon through all anchors and the outline path;
  - a W when the first pivot is below the first peak, otherwise an M;
  - badges L1 / N / L2 (W) or H1 / N / H2 (M); a triple has N1 / N2 and L3 / H3. Start and end have no badge;
  - horizontal neckline at the highest inner peak (W) or lowest inner trough (M), from the first peak to the end anchor. It follows the peaks when they are dragged.
- **Anchors**, derived when drawing from the existing geometry (pivot markers and the `confirmation-level` neckline) and the chart bars:
  - start: the highest high (W) or lowest low (M) in the bars before the first pivot, looking back as far as the gap between the first two pivots;
  - pivots: the detector's pivot markers;
  - peaks: the highest high (W) or lowest low (M) strictly between each pair of pivots;
  - end: the first close beyond the neckline after the last pivot, at the neckline price. While still developing, the detection bar at its close.
  - If a point cannot be placed in time order, the previous generic drawing is used.
- **Overlay** (`ChartCanvas.tsx`):
  - `geometryToMultiAnchorDrawing` gains a `double-top-bottom` / `triple-top-bottom` case, written inline because tests load the function on its own;
  - `buildScannerOverlayDrawings` skips the `reversal-base` box when the W/M is drawn. The zone stays in the geometry, so the measured target height is unchanged;
  - the pattern label, stage tag, developing BO trigger and measured target are unchanged.
- **Keep as drawing** (`patternToDrawings.ts`):
  - new exported `buildReversalShapeAnchors` applies the same rules;
  - the kept pattern is one unlocked W/M drawing plus its label and target ray, with no box and no separate neckline ray.

## Real data

TCS daily (`tcsDailyMED02.v1.json`, to 22 Oct 2026), Double Bottom: start 21 Apr 2026 (2,614) → L1 1 Jul → peak 30 Jul (2,495) → L2 29 Sep → breakout 21 Oct at the 2,495 neckline.

## Tests

- New `src/features/chartPatterns/__tests__/reversalShapeWM01.test.ts`:
  - W, developing W, M and triple anchors;
  - fallback to `null`;
  - the overlay draws the W with no box and the same anchors as Keep as drawing;
  - the kept drawing is unlocked, with timestamps, a label and no breakout ray;
  - the TCS real-bar W;
  - renderer fill, badges and neckline segment.
- `src/engine/__tests__/DrawingStyleSchema.test.ts`: the expected-kinds list adds the two kinds.

## Limits

- The start point is a heuristic. On a choppy run-up it may pick an early high.
- "Show necklines" does not hide this neckline (same as Head & Shoulders).
- The edit-scanner-drawing mode keeps the box and lines.

## Backup

`backups/pre_opencode_changes_20261217_134604_WM01_reversal_shape` (inside the worktree).
