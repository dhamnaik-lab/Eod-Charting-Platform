# The help names the new tab features — 27 December 2026 IST

In the draft pull request [#418](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/418). Looked at in the application, build `20261227.130028`. Not merged: that waits for the owner's word. Texts only.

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
| After joining `main` with the Backtester (#417): typecheck and whole suite | PASS: 531 files and 5,067 tests, 1 skipped |
| Rust checks | No Rust was changed for the help |
| In the application | PASS, see below |

Backup, in the worktree `new-session-f4aa29`: `backups/pre_opencode_changes_20261227_033538_help-tabs-links`.

## Test in the application — 27 December 2026 IST

Portable build `20261227.130028` from `4b33db09`.

| Check | Result |
| --- | --- |
| Help > FAQ: the section "Tabs with Several Charts" with its seven answers, the three more answers and the corrected one about sheets | PASS: all there, none cut off |
| Help > FAQ: the section "Backtester" of #417 is still there | PASS |
| Help > Keyboard Shortcuts: F2, and the new words for Ctrl+Shift+T | PASS: both there, none cut off |

Looked at in the light theme and at the normal size of the two windows only.
