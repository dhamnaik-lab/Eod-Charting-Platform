# OV-1: Chart-Pattern Overlay De-clutter, Shape-True Boxes, Trigger and Target (16 December 2026 IST)

Owner request after the QS-1 build: improve the chart overlays. The owner picked three of four
proposed fixes from the ABSLAMC Coil screenshot: de-clutter text labels, make the box match
the shape, and show trigger and target for developing setups. "Stop runaway projections"
(rays to the chart edge) was not picked and is unchanged.

## Status

**Implemented, not verified.** The agent ran no test, typecheck or build.

## What changed

Display only. Detection, scoring, lifecycle, alerts, statistics and the scan cache are
unchanged; no value is written back to a scan result, so `PATTERN_SCAN_RULESET_VERSION`
stays at 2.

**Main chart — `buildScannerOverlayDrawings` in `src/components/ChartCanvas.tsx`** (the only
function changed in that file; owner-approved exception to the protected-file list):

- Labels: boundary lines no longer carry captions ("Coil upper boundary"); only neckline
  captions stay. A single zone's caption ("Contracting range") is dropped; several zones (VCP
  T1/T2/T3, base-on-base) keep theirs. The one pattern label now sits just above the
  pattern's top at its first bar instead of on the detection bar's close, and ends with the
  quality score, e.g. `Coil / Volatility Squeeze [Developing · 4.2%] · Q76`.
- Box: a `base` zone is not drawn when the pattern has an upper and a lower boundary line and
  at least one slopes (coil, triangle, wedge, flag, diamond). Ranges/rectangles, gap, island,
  breakout and pattern-span zones are unchanged.
- Developing and near-breakout setups:
  - BO trigger: a dashed line from the pattern's last bar, labelled
    `BO 912.40 (+1.7%)` (distance from the last close). The trigger is the breakout level or
    neckline; otherwise the boundary in the signal direction extrapolated to the setup's bar;
    two-sided setups get both edges, `BO↑` and `BO↓`. Shown only when the breakout-level
    display switch is on. It replaces the old generic `Breakout` level line for these stages.
  - Measured target: when the pattern has no target of its own and is directional, a green
    dashed line at trigger ± pattern height (boundary spread at the pattern start, else the
    zone height, else resistance − support), labelled `T 960.00 (measured, +6.9%)`. Follows
    the target display setting. Two-sided setups get none.
- The rules are applied inline in that function because its unit tests load it on its own.

**Chart cards — `src/features/scanner/miniChartCardGeometry.ts`:** the same box rule; for
developing stages the same triggers (`BO`, or `BO↑`/`BO↓`) and, when the pattern has no
target, the measured target as `T`.

**New — `src/features/chartPatterns/overlayLevels.ts`:** the shared rules
(`resolvePatternTriggers`, `resolvePatternHeight`, `resolveMeasuredMoveTarget`,
`hasSlopedEnclosure`, `shouldDrawPatternZone`, `lineValueAt`), used by the cards.

## Tests

- `src/components/__tests__/ScannerOverlayGeometry.test.ts`: the shaded-box test now uses a
  range with flat boundaries (the sloped-flag box no longer draws — deliberate). New OV-1
  block: no box and no boundary captions for a coil; pattern label position and text;
  neckline and multi-zone captions kept; two-sided `BO↑`/`BO↓` triggers with no target;
  directional BO plus measured target 141; display switches; own target suppresses the
  measured one; confirmed stage draws neither; agreement with `overlayLevels.ts`.
- New `src/features/chartPatterns/__tests__/overlayLevelsOV1.test.ts`: helper rules and the
  card scene (coil: no box, `BO↑ 109`/`BO↓ 101`; triangle: BO 118, measured T 126, own
  target 124 wins; range keeps its box).

## Intentionally not changed

- Rays still extend to the chart edge (option not picked).
- `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, label layout engine, geometry builders,
  detection, scoring, Rust.
- Shading between sloped lines (would need a new drawing kind in `Renderer.ts`).

## Risks

- The pattern label moves to the pattern's top-left; on a very tall pattern it can sit far
  from the latest bar. The label-layout pass still keeps labels apart.
- A measured target is a projection, not a detector output; it is labelled "measured".
- Extrapolated two-sided triggers on a fast-converging coil can cross; only shown while the
  stage is developing or near-breakout.

## Owner validation (PowerShell 7, from the worktree)

```powershell
Set-Location "E:\TA Projects\EOD Charting Platform\.claude\worktrees\new-session-52fbd1" && npm.cmd run typecheck:renderer && npx.cmd vitest run src/components/__tests__/ScannerOverlayGeometry.test.ts src/features/chartPatterns/__tests__/overlayLevelsOV1.test.ts src/features/chartPatterns/__tests__/recognizerControlsAndBreakdownsACP05C_09B.test.ts src/components/__tests__/PatternChartCardsACP06B2.test.ts src/engine/__tests__/ScannerLabelLayout.test.ts src/components/__tests__/ScannerOverlayRemoval.test.ts src/components/__tests__/HistoricalPatternExplorerACP08.test.ts && git add src/components/ChartCanvas.tsx src/features/scanner/miniChartCardGeometry.ts src/features/chartPatterns/overlayLevels.ts src/components/__tests__/ScannerOverlayGeometry.test.ts src/features/chartPatterns/__tests__/overlayLevelsOV1.test.ts docs/changes/2026-12-16_OV1_CHART_PATTERN_OVERLAY_DECLUTTER_TRIGGER_TARGET.md && git commit -m "feat(scanner): OV-1 de-clutter pattern overlays and show developing trigger and target" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

## Backup

`backups\pre_opencode_changes_20261216_024315_overlay_declutter_bo_target` in the worktree.
