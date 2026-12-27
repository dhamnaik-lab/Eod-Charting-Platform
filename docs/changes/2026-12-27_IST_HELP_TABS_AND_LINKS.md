# The help names the new tab features — 27 December 2026 IST

On the branch `claude/help-tabs-and-links`, from `main @ 231b44f9`. Not merged, not built and not looked at in the application when this was written. Texts only.

## What changed

- **Help > FAQ** has a new section, "Tabs with Several Charts": adding charts, the grid, the links Symbol, Time frame and Crosshair, the menu of a chart, renaming a tab, one symbol on several time frames, and bringing a closed tab back.
- **Help > FAQ** also says why a time frame button is dimmed, how a watchlist opens as one tab, and why a price is dimmed. The answer about sheets was corrected: a chart has sheets, not a tab.
- **Help > Keyboard Shortcuts** lists F2, which renames the selected chart tab. Ctrl+Shift+T now says that it reopens a tab or a chart.

The number of charts a tab holds and the name of the entry "1m, 5m, 15m, 1h" are taken from the code, so they stay true.

Files: `src/components/FAQDialog.tsx`, `src/components/KeyboardShortcutsDialog.tsx`, and the new test `src/components/__tests__/helpTextsTabs.test.ts`.

## Checks

| Check | Result |
| --- | --- |
| Renderer typecheck | PASS |
| Whole renderer suite | PASS: 528 files and 5,022 tests, 1 skipped, run in two halves |
| Rust checks | Not run: no Rust was changed |
| In the application | Not run; needs a rebuild |

Backup, in the worktree `new-session-f4aa29`: `backups/pre_opencode_changes_20261227_033538_help-tabs-links`.

## To check in the application after a rebuild

Open Help > FAQ and Help > Keyboard Shortcuts: the new texts are there, and none is cut off.
