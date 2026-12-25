# A text can be typed on the chart again — 25 December 2026 IST

Merged on `main @ dcb63197`, 25 December 2026, in [PR #364](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/364), from the branch `claude/undo-redo-app-test-results`. Tested in the application, build `20261225.085910`: three of four checks pass, the third in part (see the results below). TypeScript only. It repairs the fault found in the [checks of undo and redo](2026-12-25_IST_UNDO_REDO_APP_TEST_RESULTS.md).

## What was wrong

A click with the Text tool opened the text field and closed it again in the same click. The empty text was removed, so nothing stayed on the chart. The build of 24 December, 10:41, did the same.

The field opens while the mouse button goes down, and takes the focus. After that the browser gives the focus to what was clicked, which is the chart. The field then counted as left empty.

## What changed

When the left button goes down with the Text tool, the chart tells the browser not to move the focus (`onMouseDownCapture` in `ChartCanvas.tsx`, one condition). The chart gives itself the focus just before that, as with every click, so its keys work as before.

Not changed: all other tools, the other mouse buttons, editing a text with a double-click, and what `Enter`, `Esc` and a click elsewhere do.

## Files

- `src/components/ChartCanvas.tsx`
- New test: `src/components/__tests__/textToolFocus.test.ts`

Backup, in the worktree `.claude/worktrees/scanner-slice-a-layout-46b439/backups`: `pre_opencode_changes_20261225_003409_text_tool_focus`.

## Checks, on Windows

- Typecheck of the renderer: PASS.
- Whole renderer test suite, in four parts at the same time: 4,262 tests pass, 1 skipped.
- The new test runs the real mouse handler of the chart in the order of a browser. Without the repair it fails.
- In build `20261225.001259` the same thing was done from outside, by stopping the browser from moving the focus. The field then stayed open, and a text could be typed, cancelled, undone and brought back.
- Not run: Rust checks (no Rust file changed).

## Windows checks

1. Choose the Text tool and click the chart. Expect an open field with the cursor in it. Type a word and press Enter. Expect the text on the chart.
2. Do it again and press `Esc`. Expect no text.
3. Double-click the text, change it and press Enter. Expect the new words. `Ctrl+Z` gives the old words back.
4. Click the first point of a trend line and press `Esc`. Expect the line to be cancelled, as before.

## Results in the application, 25 December 2026

Portable build `20261225.085910` (`EOD Chart.exe` SHA-256 `1DBDEE3926F135A6AC74B5F925441D14541D92AB4B9CBA88500CDA9C655B0288`), built by the owner. Tested by Claude on the actual profile and `EOD DATABASE`, as the owner asked, in a chart tab of its own with INFY. The mouse and keyboard were driven over the debugging port of the app. The page was not changed or helped.

1. **PASS.** The field opened with the cursor in it. "Breakout" and Enter: the text stayed on its day, as one step for Undo.
2. **PASS.** A word and `Esc`: no text, and no new step.
3. **PARTLY.** The double-click opened the field with the old word, and `Ctrl+Z` gave the old word back. But the new word could not be typed: only its last letter stayed. "Reversal" became "l". New words put in at once, as with a paste, were right.
4. **PASS.** The line was cancelled, and the next click did not finish it.

### Found: a changed text keeps only its last letter

After every typed letter the whole text is selected again, so the next letter replaces it. The effect that gives the field its focus in `ChartCanvas.tsx` runs at every change of the text (`[inlineTextEditor]`), not only when the field opens, and it selects the text of a field that is not new. The code is in the first commit of 22 September 2026, so it is not from this repair. The field for the text in Drawing Properties is a different one; it was not tried. Repaired later the same day, see the next part.

### State after the test

The test text and the test tab were removed. The settings of both databases with the layout, the app settings with the alerts, the database list and the browser settings are the same as before, compared value by value. The app was closed.

Evidence, in the worktree `scanner-target-symbols-ui-1648bc`: `tmp/fixtures/text-tool-app-test-20261225` (screens, tools, the state before and after).

## Repair: a changed text keeps every letter

On the branch `claude/text-tool-checks-and-next-3c8e20`, in [PR #365](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/365), merged on `main @ 93a2748d`, 25 December 2026. Asked for by the owner after the results above. TypeScript only.

**Before:** the effect ran at every change of the text and selected it again. **Now:** it runs only when the field opens (`[inlineTextEditor?.drawingId]`). The old words are still selected at the start, so typing replaces them, and a click or the `End` key in the field lets you add to them.

Not changed: new texts, `Enter`, `Esc`, a click elsewhere, Undo and Redo, the field in Drawing Properties.

Files: `src/components/ChartCanvas.tsx` (one line and a comment) and `src/components/__tests__/textToolFocus.test.ts` (four new tests). They run the real effect from the source. Without the repair two of them fail, one with the same "l" instead of "Reversal" as in the application.

Checks: typecheck PASS; whole renderer suite, in four parts at the same time, PASS (4,266 tests, 1 skipped). Not run: a build with this repair, the application, Rust checks (no Rust file changed).

Backup, in the worktree `.claude/worktrees/scanner-target-symbols-ui-1648bc/backups`: `pre_opencode_changes_20261225_094721_text_edit_last_letter`.

Windows check, in a new build: check 3 above. Type several letters, and also press `End` and add a word.
