# RF3: the four smaller issues from the review of PRs #252-#267 (18 December 2026 IST)

## Status

**Merged on `main @ 2ab349b`** (PR #270, 18 December 2026 IST; GitHub "Renderer tests, typecheck, build" passed). Implemented on branch `fix/eod-review-small-issues-rf3` (cut from `main @ a04c685`, which holds RF1, PR #268, and RF2, PR #269). Owner-approved ("Fix the 4 smaller issues"), 18 December 2026 IST. Each issue was first confirmed in the code on `main @ a04c685`. TypeScript/React only, no Rust. `ChartEngine.ts`, `Renderer.ts` and `ScaleManager.ts` are not edited.

**Backup:** none. The owner chose a cloud branch and pull request instead of editing on his PC, so `main` stays untouched until he merges.

## Fixes

1. **Target and Stop Loss labels showed four decimals.** The labels in `buildScannerOverlayDrawings` ([ChartCanvas.tsx](../../src/components/ChartCanvas.tsx)) printed the stored price as it is, and that price is kept to four decimals (for example `Target 2512.6275`). They now print two decimals, like the breakout label next to them (`Target 2512.63 (+3.8%)`, `Stop Loss 2401.44`). Only the label text changes: the dashed lines stay at the exact stored price.
2. **Escape stopped closing the Indicator Settings window after "Keep editing".** After "Keep editing", focus was sent to the dialog's own close button. Inside an app window that header is not drawn, so the button does not exist; when the "Keep editing" button was removed, focus fell out of the window and the window no longer received Escape. [IndicatorSettingsDialog.tsx](../../src/components/IndicatorSettingsDialog.tsx) now sends focus to the close button when there is one and to the settings panel otherwise (`keepEditingFocusTarget`), for both the button and Escape on the question. With changes still unsaved, the next Escape asks the discard question again, as the first one did.
3. **Auto Draw only looked at the right-most 800 bars.** `analyzeAutoDraw` ([engine.ts](../../src/features/autoDraw/engine.ts)) now reads every bar on screen (`AUTO_DRAW_ANALYSIS_MAX_BARS`, a safety bound of 50,000 bars). `resolveAutoDrawRange` takes the cap as an optional third argument and still defaults to 800. **Wider than the review item:** on a view longer than 800 bars, `adaptiveSwings` goes on past 16 x ATR (24, 32, 48, 64, ... up to 16 more sizes) until the zigzag has at most 10 confirmed swings, because years of bars still have too many swings at 16 x ATR. Views of up to 800 bars use the same eight sizes and give the same result as before. **Not changed:** the Chart Patterns "Visible range" scan ([visibleScan.ts](../../src/features/chartPatterns/visibleScan.ts)) shares `resolveAutoDrawRange` and keeps the 800-bar cap.
4. **After "Apply all", undo took one press per drawing.** Applied Auto Draw drawings already carry one id prefix per preview (`autodraw:<run id>:`). `removeLastTabDrawing` ([chartTabStateMutationService.ts](../../src/features/charts/chartTabStateMutationService.ts)) now removes the last unlocked drawing and, when it came from Auto Draw, every other unlocked drawing with the same prefix (`autoDrawBatchKey` in [toDrawings.ts](../../src/features/autoDraw/toDrawings.ts)). So one Undo answers one Apply, for "Apply all" and for "Apply selected". **Behaviour to know:** the grouping is read from the drawing ids, so it also holds after a restart; a drawing from that Apply that the owner has locked stays; ordinary drawings still undo one at a time; a drawing added after the Apply is undone first, and the next Undo takes the Auto Draw set. The toast after Apply now reads "N Auto Draw drawings added. One Undo removes them all."

## Tests

- New `src/components/__tests__/reviewSmallIssuesRF3.test.ts` (issues 1 and 2): the real `buildScannerOverlayDrawings` gives `Target 2512.63 (+3.8%)`, `Stop Loss 2401.44`, `Target 2500.00` and `Stop Loss 98.10`, with the lines at the exact stored price; the "Keep editing" focus rule and its wiring.
- New `src/features/autoDraw/__tests__/autoDrawAllVisibleBarsRF3.test.ts` (issue 3): the range helper's default and the new cap; a 3,000-bar view analysed from its first bar; a range high left of the last 800 bars is found; a partly visible history; a larger swing size on long views; an 800-bar view unchanged; the "Visible range" scan still capped at 800.
- New `src/features/charts/__tests__/autoDrawBatchUndoRF3.test.ts` (issue 4): the batch key; one Undo for one Apply; a later drawing undone first; two Applies undone one after the other; a locked member stays; ordinary drawings one at a time; the toast text.
- On `main @ a04c685` (the fixes stashed) 16 of these 21 tests fail; with the fixes all pass.

## Checks (agent, cloud copy, after `npm ci`)

- `npm run typecheck:renderer`: PASS
- `npm test`: PASS (367 files passed, 1 skipped; 2,784 tests passed, 1 skipped)
- `npm run build:renderer`: PASS
- Auto Draw timing on made-up histories of 801 to 20,000 bars: 3 to 7 ms per analysis, at most 10 confirmed swings.
- Rust: not changed, so no `rustfmt --check` or cargo run.
- On-screen check on Windows: not done (owner, after rebuilding the portable build).

## Owner acceptance on Windows (portable build from this branch or `main` after merge)

1. Show a chart pattern with its target and stop loss (for example from the Scanner): the labels read like `Target 2512.63 (+3.8%)` and `Stop Loss 2401.44`, two decimals.
2. Open an indicator's settings, change a value, press Escape, press "Keep editing", then press Escape again: the discard question comes back (before, nothing happened). "Discard" then closes the window.
3. Zoom out until well over 800 daily bars are on screen (four years or more) and press Auto Draw: swings, lines and zones use the whole view, not only the right-hand part. On a view of a year or two the result is the same as before.
4. Press Auto Draw, then "Apply all", then Ctrl+Z once: every drawing from that Apply goes. Draw a line of your own after an Apply: the first Ctrl+Z removes your line, the second removes the Auto Draw set.

## Not fixed here

Known small issue, not part of the review list: a pattern label near the top of the chart can overlap the price header.
