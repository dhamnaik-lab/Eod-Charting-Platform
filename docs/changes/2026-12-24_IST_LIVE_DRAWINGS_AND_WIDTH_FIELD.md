# Live drawings let the user's drawings through, and the Width field is free — 24 December 2026 IST

Branch `claude/practical-davinci-5038a9`, from `main @ 60282e31`. In a pull request of its own, not merged when this was written and not tested in the application. TypeScript only. It repairs faults 1 and 2 of the 15 checks in the application (build `20261224.185110`, [PR #359](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/359)).

## What was wrong

1. With Chart Patterns on, a trend line across a live Rectangle could not be selected at any of 79 places. A click took the live box, a level line or a map marker. Only live patterns of the seven pattern kinds (XABCD, Head and Shoulders, Double Top and so on) let the user's drawings through.
2. In Drawing Properties, tab Style, the colour button lay over the Width field. The button is about 120 px wide, its column was 52 px.

## What changed

1. **A drawing of yours under the pointer always wins over a live drawing** of the Scanner or Chart Patterns, of any kind. This is so for a click, a drag, a right-click and a double-click, and also when your drawing is locked.
2. **The Width field can be read and clicked.** The colour button has a column of 130 px, enough for the widest colour text. The Opacity text of the fills is visible again too. In a window narrower than about 600 px, Width, Style and Opacity become a little narrower.

As before:

- A click on a map marker selects its pattern when no drawing of yours is under the pointer.
- A press on a live drawing moves the chart.
- The order among your own drawings, also locked ones, is the same.

## How it works

- The chart keeps a list of the drawings to try under the pointer, the top one first. The live drawings now stand at the end of that list. What is drawn on top of what is not changed.
- The filled area of a pattern, and a locked pattern, still give way to your other drawings. They no longer give way to a live drawing.
- `isLiveScannerDrawing` in `ScannerLabelLayout.ts` tells a live drawing by its id (`scanner-overlay:` or `scanner-map-marker:`).

## Good to know

- A map marker that lies inside a filled drawing of yours, such as a box, cannot be clicked there. Your drawing is taken.

## Found, not changed

- **The dashed preview of Auto Draw lies over the user's drawings in the same way**, until it is applied or cancelled. From reading the code. Its ids start with `autodraw-preview:`.

## Files

- `src/engine/ChartEngine.ts`, `src/engine/ScannerLabelLayout.ts`
- `src/components/ChartDrawingPropertiesDialog.tsx`
- Tests added to `patternDrawingMouse.test.ts` (19), `drawingHitTestCandidatesPERF01.test.ts` (1) and `patternDrawingProperties.test.tsx` (1)

Not changed: how drawings and live patterns look, the format of saved workspaces, the scanner, Rust. No dependency was added.

Backup, in the worktree `.claude/worktrees/rights-step-3-complete-notice-7d7be5/backups`: `pre_opencode_changes_20261224_194449_live-drawing-hit-and-width-field`.

## Checks, on Windows

- Typecheck of the renderer: PASS.
- Whole renderer test suite, in four parts: PASS (4,129 tests, 1 skipped).
- On the old code, 18 of the 21 new tests fail. The other three check things that must stay as they were.
- The Drawing Properties window was opened on a test page in a browser, not in the application:
  - All 31 kinds of drawing with a row for each line, 181 rows, at window widths of 560, 600, 720 and 1000 px. No button lies over a field, every field can be clicked, and no label is cut. With the old columns, all 181 rows were wrong at both widths tried (560 and 720 px).
  - At 560 px, a new width was clicked and typed for an XABCD, a Fibonacci Retracement and a trend line. A trend line has another form, which did not have the fault.
- Not run: the application, a build, Rust checks (no Rust file changed).

## Windows checks

1. Switch on Chart Patterns with all patterns and History. Draw a trend line across a live Rectangle. Click it at several places, also on a level line of the Rectangle. Expect your line to be selected. Drag it. Expect the line to move, not the chart.
2. Click a map marker (◆) away from your drawings. Expect its pattern to be shown.
3. Drag the chart from inside a live Rectangle. Expect the chart to move.
4. Open Drawing Properties of an XABCD and of a Fibonacci Retracement. Change a Width and save. Expect the new width on the chart. Make the window as narrow as it goes. Expect every field to be free.
