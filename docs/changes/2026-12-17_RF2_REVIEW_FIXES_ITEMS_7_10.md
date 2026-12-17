# RF2: fixes for review items 7-10 of PRs #252-#267 (17 December 2026 IST)

## Status

**Merged on `main @ a04c685`** (PR #269, 17 December 2026 IST). Implemented on branch `fix/eod-review-items-7-10` (cut from `main @ 268b0c9`, which holds RF1, PR #268). Owner-approved ("Yes" to fixing items 7 to 10 the same way, on a new branch with a pull request), 17 December 2026. Each item was first reproduced on `main @ 268b0c9`. TypeScript/React only, no Rust. **`ChartEngine.ts` is edited** (item 9, the mouse-down handler); `Renderer.ts` and `ScaleManager.ts` are not.

**Backup:** none. The owner chose a cloud branch and pull request instead of editing on his PC, so `main` stays untouched until he merges.

## Fixes

7. **Auto Draw kept lines that price had already broken.** `findTrendlines` ([engine.ts](../../src/features/autoDraw/engine.ts)) checked closes only between a line's two anchor swings, so after a rise and a fall the old rising support (and the channel built on it) was still drawn far above the latest price. On the real TCS bars, a view from 30 Sep 2025 to 25 Jun 2026 drew a "rising support" near 3,380 with the close at 2,094.70. The close check now runs from the first anchor to the right edge of the range, with the same 0.25 x ATR allowance. A broken line is not drawn, and a channel is no longer built on one. The lines the owner checked on the full 2026 TCS and INFY views are unchanged.
8. **Escape and the Auto Draw preview.** Two causes, two fixes.
   - *After a click on the chart, Escape did not close the preview.* The chart's own key handler takes Escape first and marks it handled, so the panel's listener ignored it. The chart's Escape branch in [ChartCanvas.tsx](../../src/components/ChartCanvas.tsx) now closes the preview itself when the tool is the cursor or crosshair. With a drawing tool picked, the first Escape only puts the tool down, as before, and the next one closes the preview.
   - *Inside a settings window, Escape closed the preview and left the window open.* The panel's listener took the key before the window's. [AutoDrawPanel.tsx](../../src/components/AutoDrawPanel.tsx) now leaves Escape alone when it was pressed inside another window (`isEscapeForAnotherWindow`), so the window closes and the preview stays; a second Escape, once focus is back on the chart or page, closes the preview.
9. **Auto Draw zones blocked dragging the chart.** Pressing on a locked drawing selected it and then swallowed the drag. In `ChartEngine.ts` a press on a locked drawing still selects it, and the drag now pans the chart. The drawing does not move. **This applies to every locked drawing**, not only the Auto Draw preview: a drawing the user locked, and locked scanner overlays, also let the chart pan when dragged. Unlocked drawings drag as before.
10. **Settings windows on duplicated tabs shared one window.** A duplicated tab copies its indicators with the same ids, and the window id was built from the indicator id alone, so in tiled view the two tabs' settings windows were one window: they opened on top of each other and closing one closed both. `indicatorSettingsWindowId` and `customFormulaWindowId` take an optional chart-tab scope (`indicator-settings:<tab id>:<indicator id>`, `custom-formula:<tab id>:<indicator id>`), which `ChartCanvas.tsx` passes through `ChartPaneControlsOverlay.tsx` and uses when it raises an open window. Ids without a tab (the Toolbar's new-formula window, `custom-formula:new`) are unchanged. Also, a window opened through `openRegisteredWindow` ([registeredWindow.ts](../../src/components/common/registeredWindow.ts)) that would land exactly on an open, showing window now starts 28 px down and right (`cascadeRegisteredWindowBounds`), so the second tab's window does not hide the first.

## Tests

- New `src/features/autoDraw/__tests__/autoDrawStaleLinesReview7.test.ts` (item 7): rise-then-fall and fall-then-rise shapes draw no broken line or channel; a held rise still gets its support line and channel; no line on 24 TCS / INFY views is broken by more than the allowance; the TCS view to 25 Jun 2026; the owner-checked 2026 lines are kept. Four of the six tests fail on `main @ 268b0c9`.
- New `src/engine/__tests__/lockedDrawingPanReview9.test.ts` (item 9): a drag from inside a locked box pans the chart, keeps the box selected and does not move it (fails on `main @ 268b0c9`); an unlocked box is still moved and the chart does not pan.
- New `src/components/__tests__/reviewFixesItems7to10.test.tsx` (items 8 and 10): the chart's Escape branch and the panel's check (source checks), `isEscapeForAnotherWindow`, the scoped window ids, two tabs' windows opening one step apart and closing alone, the cascade rule, and the wiring.
- Updated `src/engine/__tests__/drawingHitTestCandidatesPERF01.test.ts`: its locked-drawing step now also expects the pan, and the next step looks up its anchor again after that pan. Nothing was skipped or removed.

## Checks (agent, cloud copy, after `npm ci`)

- `npm run typecheck:renderer`: PASS
- `npm test`: PASS (364 files passed, 1 skipped; 2,762 tests passed, 1 skipped)
- `npm run build:renderer`: PASS
- Rust: not changed, so no `rustfmt --check` or cargo run.
- On-screen check on Windows: not done (owner, after rebuilding the portable build).

## Owner acceptance on Windows (portable build from this branch or `main` after merge)

7. Open a stock that rose and then fell a long way inside the visible bars and press Auto Draw: no rising support line or channel sits far above today's price. TCS and INFY daily for 2026 still show the same lines as before.
8. Press Auto Draw, click once on the chart, press Escape: the preview closes. Press Auto Draw again, open an indicator's settings, click inside that window, press Escape: the window closes and the preview stays; press Escape again and the preview closes.
9. Press Auto Draw on a chart that shows a zone box, then drag the chart from inside the box: the chart moves. Lock one of your own drawings and drag from it: the chart moves and the drawing stays put.
10. Duplicate a chart tab, switch to tiled view, and open the same indicator's settings on both tabs: two windows appear, the second a little down and right of the first, and closing one leaves the other open.

## Not fixed here

The four smaller issues from the review: Target / Stop Loss shown to 4 decimals, Escape after "Keep editing", the Auto Draw 800-bar limit, and Apply all undoing one drawing at a time. They are fixed in [RF3](2026-12-18_RF3_REVIEW_SMALL_ISSUES.md).
