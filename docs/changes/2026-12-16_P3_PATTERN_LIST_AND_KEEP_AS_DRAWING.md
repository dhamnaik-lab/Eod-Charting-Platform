# P3: Pattern List and Keep as Drawing (16 December 2026 IST)

## Status

**Implemented on branch `claude/p3-pattern-list`** (cut from `origin/main @ 89f3b38`; independent of P4 #245, slice B #246 and P2 #247). Owner-approved design (owner review points 8 and 9). Renderer only; no Rust change. The agent ran no tests, builds or app runs; the owner runs the chained typecheck + focused Vitest + commit command. Awaits the owner's rebuild for an on-screen check.

## Findings

- The chart's only view of its patterns was the "n / N" stepper pill (`HistoricalPatternExplorer.tsx`), stepping through `explorerEpisodes` in `ChartCanvas.tsx` (toolbar scan results or a Scanner Pattern Map for the chart).
- The only path to editable drawings was the automatic promotion in `ChartCanvas.tsx` for range-family patterns opened from the Scanner ("… added as editable drawings"). Its builder (`buildScannerOverlayDrawings` with `editable: true`) leaves out necklines, levels and the head-and-shoulders shape, so it could not serve other pattern types.

## Change

- New `src/features/chartPatterns/patternToDrawings.ts`:
  - `buildPatternListRows(episodes, bars)`: rows newest first with pattern, end date, stage, quality (rounded), length in bars (pattern start to end, inclusive; from the geometry when there is no start date), breakout trigger(s) and target.
  - `resolvePatternFigures`: breakout and target by the overlay's rules in `overlayLevels.ts` (explicit breakout or neckline first, else the boundary in the signal's direction at the pattern's bar; two triggers for a two-sided setup); the pattern's own projected target wins over the measured move.
  - `buildKeptPatternDrawings(source, bars, { idSeed, palette })`: unlocked drawings with ids `pattern-kept:<seed>:…` and source-bar timestamps. Zones become rectangles (a flat base box is skipped for sloped boundaries, as on the overlay); boundary lines and necklines become trend lines or rays; a head-and-shoulders becomes the Head and Shoulders drawing tool (LS, N1, Head, N2, RS, plus Target and Stop when projected) instead of separate lines; the breakout level becomes a horizontal ray from the pattern's last bar only when no resistance, support or neckline line already marks it; the target becomes a horizontal ray in the target colour (not for a head-and-shoulders that already carries it); a text label with the pattern name sits above the pattern's first bar. Colours follow the pattern's direction in the theme-aware overlay palette.
- `src/components/HistoricalPatternExplorer.tsx`: optional props `listOpen`, `listRows`, `onToggleList`, `onSelectEpisode`, `onKeep`. With them the pill gets **Keep** (current pattern) and **List** buttons; the list panel (`PatternListPanel`, about 300 px tall, scrolling, sticky header) opens under the pill with one row per pattern, the current one highlighted, a row click showing that pattern and a Keep button per row. Without the props the pill is unchanged.
- `src/components/ChartCanvas.tsx`:
  - The stepper's show-episode code is now `showExplorerEpisode(index)`, used by both the stepper and the list (same centring, overlay and selection as before).
  - List open state, rows built only while the list is open, and closing on Escape, the List button or a pointer-down outside the pill.
  - `handleKeepPattern(index)`: re-resolves the episode on the chart's price basis (`resolveScannerOverlayPriceBasis`), adds the kept drawings to the chart tab, selects the main one, picks the cursor tool and shows "<Pattern> kept as drawings." (or a warning when nothing can be placed). Keeping the current pattern stops its live overlay drawing so it is not shown twice; stepping on draws overlays as before. Keeping again adds a second set.

## Not changed

The overlay builder `buildScannerOverlayDrawings` and its tests; the automatic range-pattern promotion from the Scanner; pattern detection, scoring, lifecycle and scan plans; the Pattern Map outlines; drawing storage (kept drawings are ordinary chart drawings); Rust.

## Tests

- New `src/features/chartPatterns/__tests__/patternListKeepP3.test.tsx`: bar lookup; pattern length with and without a start date; list rows (order, rounding, explicit and two-sided breakouts, projected target); kept drawings for a range pattern (rectangle, trend line, target ray, label, timestamps, no duplicate breakout ray), a triangle (trend line, ray, two breakout rays) and a head-and-shoulders (seven-anchor tool, no extra rays); separate ids per keep; nothing without bars or geometry; the pill without the new props; list rendering, active row, Keep, List and row-click wiring; ChartCanvas wiring source checks.
- Unchanged and expected to pass: `HistoricalPatternExplorerACP08.test.ts` (pill props are optional; the show-episode code keeps its calls), `ScannerOverlayGeometry.test.ts`, `ScannerOverlayRemoval.test.ts`, `toolbarModesP1.test.ts`, `overlayLevelsOV1.test.ts`.

## Risks to watch

- List figures come from the episode as stored; when the chart's price basis differs from the scan's (adjusted chart, raw scan), list prices can differ slightly from the drawn overlay, while kept drawings use the re-resolved overlay.
- A kept pattern adds several drawings one by one, so undo removes them one at a time.
- Kept head-and-shoulders Target and Stop anchors sit five bars after RS, as on the overlay, which can be past the last bar.
- This branch and P2 (#247) both edit the session handoff note; whichever merges second needs a small doc merge.

## Owner check after rebuild

Run the toolbar Chart Patterns scan in History mode on a symbol with several patterns: List shows all of them newest first and a row click jumps to that pattern; Escape or a click outside closes it. Keep on a triangle, a head-and-shoulders and a rectangle: each becomes movable, editable drawings that survive a restart, and the live overlay of the kept pattern no longer draws over them.
