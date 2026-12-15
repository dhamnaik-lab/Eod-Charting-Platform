# OV-2: Theme-Aware Chart-Pattern Overlay Colours (16 December 2026 IST)

Owner report: yellow pattern drawings on a white chart were hard to read (NSE:ABSLAMC Coil,
classic light theme). Cause: overlay and chart-card colours were fixed values tuned for dark
charts (neutral `#f0c34e`, bullish `#20d18b`), applied whatever the theme.

## Status

**Implemented, not verified.** The agent ran no test, typecheck or build. Committed together
with OV-1, whose working-tree changes were still uncommitted.

## What changed

- New `src/features/chartPatterns/overlayPalette.ts`: the dark palettes (exactly the previous
  chart and card colours), one light palette, and `isLightBackground` (WCAG relative
  luminance of the theme background above 0.4; unknown colours count as dark).

  | Use | Dark chart (unchanged) | Light (new) |
  |---|---|---|
  | Neutral / two-sided | `#f0c34e` | `#b45309` |
  | Bullish | `#20d18b` | `#047857` |
  | Bearish | `#ff5757` | `#b91c1c` |
  | Target / stop | `#22c55e` / `#ef4444` | `#15803d` / `#b91c1c` |
  | Target reached / failed / expired | `#5a9e82` / `#a8646a` / `#7f8a99` | `#3f7a62` / `#9b4a52` / `#5b6472` |

  Every light colour has at least 4.5:1 contrast on white (5.0 to 6.5); the old yellow had 1.7.
- `src/components/ChartCanvas.tsx`: the palette follows the chart theme background
  (`chartTheme.background`, so custom chart colours count). `getScannerOverlayColor`,
  `buildScannerOverlayDrawings`, the Pattern Map markers and the Pattern Map geometry take an
  optional palette; without one they use the previous dark colours, so tests that load these
  functions on their own are unaffected. Target and stop lines use the palette.
- `src/features/scanner/miniChartCardGeometry.ts`: `resolveMiniCardLifecycleStyle` and
  `buildMiniChartCardScene` take an optional palette (default: previous card colours); target,
  stop and breakout-pivot colours come from it.
- `src/components/PatternChartCard.tsx`: picks the light or dark card palette from the active
  app theme (optional `lightTheme` prop to force it), and darkens the stage and direction
  badge text on light themes. The theme is read without a React hook because tests call the
  component as a plain function; after a theme switch, open cards recolour on their next
  render (page change, filter or new scan).

## Tests

- New `src/features/chartPatterns/__tests__/overlayPaletteOV2.test.ts`: light/dark detection,
  every built-in theme follows its mode, dark colours unchanged, light colours ≥ 4.5:1 on
  white, card scene uses the given palette.
- `src/components/__tests__/ScannerOverlayGeometry.test.ts`: chart overlay uses the light
  palette when given and the dark colours otherwise.

## Not changed

- Theme definitions, `Renderer.ts`, `ChartEngine.ts`, `PatternChartCardGrid.tsx`, the editable
  Rectangle colour (`#3b82f6`) and the blue projection line.

## Owner validation (PowerShell 7, from the worktree)

One commit for OV-1 and OV-2:

```powershell
Set-Location "E:\TA Projects\EOD Charting Platform\.claude\worktrees\new-session-52fbd1" && npm.cmd run typecheck:renderer && npx.cmd vitest run src/components/__tests__/ScannerOverlayGeometry.test.ts src/features/chartPatterns/__tests__/overlayLevelsOV1.test.ts src/features/chartPatterns/__tests__/overlayPaletteOV2.test.ts src/features/chartPatterns/__tests__/recognizerControlsAndBreakdownsACP05C_09B.test.ts src/components/__tests__/PatternChartCardsACP06B2.test.ts src/engine/__tests__/ScannerLabelLayout.test.ts src/components/__tests__/ScannerOverlayRemoval.test.ts src/components/__tests__/HistoricalPatternExplorerACP08.test.ts src/features/scanner/__tests__/frontendLayerBoundary.test.ts src/features/app/__tests__/themeSystemAudit.test.ts && git add src/components/ChartCanvas.tsx src/components/PatternChartCard.tsx src/features/scanner/miniChartCardGeometry.ts src/features/chartPatterns/overlayLevels.ts src/features/chartPatterns/overlayPalette.ts src/components/__tests__/ScannerOverlayGeometry.test.ts src/features/chartPatterns/__tests__/overlayLevelsOV1.test.ts src/features/chartPatterns/__tests__/overlayPaletteOV2.test.ts docs/changes/2026-12-16_OV1_CHART_PATTERN_OVERLAY_DECLUTTER_TRIGGER_TARGET.md docs/changes/2026-12-16_OV2_THEME_AWARE_OVERLAY_COLOURS.md && git commit -m "feat(scanner): OV-1/OV-2 de-clutter pattern overlays, developing trigger and target, theme-aware colours" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

## Backup

`backups\pre_opencode_changes_20261216_025848_overlay_theme_colours` in the worktree.
