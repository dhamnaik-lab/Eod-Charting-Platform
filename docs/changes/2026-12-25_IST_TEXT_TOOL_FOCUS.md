# A text can be typed on the chart again — 25 December 2026 IST

Branch `claude/undo-redo-app-test-results`, from `main @ 13ebfebe`. In [PR #364](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/364), not merged when this was written. The repair is not tested in the application. TypeScript only. It repairs the fault found in the [checks of undo and redo](2026-12-25_IST_UNDO_REDO_APP_TEST_RESULTS.md).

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
- Not run: a build with this repair, Rust checks (no Rust file changed).

## Windows checks

1. Choose the Text tool and click the chart. Expect an open field with the cursor in it. Type a word and press Enter. Expect the text on the chart.
2. Do it again and press `Esc`. Expect no text.
3. Double-click the text, change it and press Enter. Expect the new words. `Ctrl+Z` gives the old words back.
4. Click the first point of a trend line and press `Esc`. Expect the line to be cancelled, as before.
