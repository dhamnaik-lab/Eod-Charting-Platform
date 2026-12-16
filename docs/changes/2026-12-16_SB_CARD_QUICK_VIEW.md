# Slice B: Card Quick-View Popup (16 December 2026 IST)

## Status

**Implemented on branch `claude/card-quick-view-slice-b`** (cut from `origin/main @ 89f3b38`; independent of P4, PR #245). Owner-approved design ("Approve"). The agent ran no tests, builds or app runs; the owner runs the chained typecheck + focused Vitest + commit command. Awaits the owner's rebuild for an on-screen check.

## Finding

Chart cards drew a 280×132 SVG of a 24-140 bar slice (pattern span plus 12 bars each side). Clicking the chart did nothing; the only way to see more was Open Chart, which leaves the Scanner. Each card already holds the symbol's full EOD history in the shared bar map, so a larger view needs no new loading.

## Change

- `src/features/scanner/miniChartCardGeometry.ts`: `sliceMiniChartBars` takes optional `MiniChartWindowOptions` (`padBefore`, `padAfter`, `fallbackBars`) and `buildMiniChartCardScene` passes them through. Omitted values keep the card window exactly (12/12 for a dated pattern; 10 after and 80 bars for an undated one).
- `src/components/PatternChartCard.tsx`:
  - The chart drawing moved verbatim into the exported `PatternMiniChartSvg` (defaults draw the card: `pattern-card-svg`, height 132, level labels 8.5). The card uses it.
  - New optional `onQuickView`: the chart area becomes a button ("Quick view", zoom-in cursor, Enter/Space). Without a handler the card renders as before.
  - Badge/chip/button styles, `formatCompactPrice` and `isActiveThemeLight` are exported for the quick view.
- New `src/components/PatternQuickView.tsx`: modal dialog (portal, `useDialogFocus` for Escape, Tab wrap and focus return) over a dimmed backdrop.
  - Header: exchange:symbol, pattern name, stage (or direction) badge, "n / N" position, Prev, Next, Close.
  - Chart: 960×440 (scales down), up to 260 bars: the pattern plus 40 bars before and 20 after where the data has them (160 bars for an undated result); same overlays and theme colours as the card, level labels at 11.
  - Figures (only those the result has): Quality, Distance, Scale and span, Breakout, Target, Stop, Signal date, Pattern start/end, Last close, Matches in history.
  - Actions: Open Chart (closes the quick view first), + Watchlist, Alert.
  - Prev/Next and ← → walk the filtered, sorted card list; the card page follows so the result's bars load. Arrow keys are ignored while a select or input has focus.
  - Closes on Escape, ✕, or a press on the backdrop.
- `src/components/PatternChartCardGrid.tsx`: passes `onQuickView` to each card.
- `src/components/ScannerWindow.tsx`: `quickViewKey` state; renders the quick view in the cards area. It closes when its result leaves the card list (new scan, filter change, database switch clears results) or when the Results cards are no longer shown (window closed, other section, table layout, formula results).

## Not changed

Table view, Pattern Map, Open Chart behaviour, scanning, cache, alerts, Rust, chart engine. + Watchlist is a native `<select>`, so it needs no stacking change inside the dialog.

## Tests

New `src/components/__tests__/PatternQuickViewSliceB.test.tsx`: card window unchanged and quick-view window wider (dated and undated); quick-view cap at 260 bars and 960 width; Prev/Next steps, page changes, both ends and a missing key; static render of the dialog (role, position, figures, all actions, enabled Prev/Next mid-list); loading placeholder and disabled Prev at the start; the card's SVG equals `PatternMiniChartSvg` with card defaults, with and without the quick-view button; source wiring in the grid and Scanner window. Existing `PatternChartCardsACP06B2.test.ts` and `overlayLevelsOV1.test.ts` cover the card scene and render unchanged.

The SVG move was made mechanically (lines cut and re-indented, five attributes parameterised with the card's values as defaults); no test compares against a pre-change snapshot.

## Watch on screen

- Click a card chart: the quick view opens with a wider chart; ← → and Prev/Next move through cards and across pages.
- Escape closes only the quick view; focus returns to the card (unless Prev/Next changed the page).
- Light and dark themes: chart colours and badge text match the cards.

## Backup

`backups/pre_opencode_changes_20261216_201910_SB-card-quick-view` (in the worktree `details-dropdown-outside-click-8ace2a`).
