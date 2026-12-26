# The marks of the user's own signal rules, and the crosshair, stay after a change of tab

Date: 26 December 2026 IST. Branch `claude/signal-marks-after-restart`, from `main @ b121cff8`. Not merged when this was written.

## The fault

The BUY and SELL marks of the user's own signal rules were gone after a restart of the application, while the toolbar still counted the rule. Found in the application test of the [Backtester window](2026-12-26_IST_BACKTESTER_B2_WINDOW.md).

`ChartCanvas` makes a new chart engine each time the chart shows another tab, and also when a saved workspace replaces the first tab at the start. The rules are the same for every tab, so they did not change at that moment, and nothing sent them to the new engine. The same happened to the volume profile, which the same lines send.

The review of the correction found the same fault for the crosshair: it stays the chosen tool when the tab changes, so nothing told the new engine, and its lines were gone while the toolbar still showed it. The owner asked to correct it here too.

Reproduced in a test page in the cloud with the real `ChartCanvas` (WebKit): the marks and the crosshair were there, and gone after the tab changed. The start of the whole application was not reproduced there.

## The correction

The effects in `src/components/ChartCanvas.tsx` that send the volume profile, the signal rules and the chosen tool now run for each new engine. They use the same state value as the display settings (Log, theme and others) since their own correction. With it, the marks and the crosshair stay in the same test page.

## Checks

| Check | Result |
| --- | --- |
| Two new tests in `ChartCanvasDisplaySyncEngine.test.ts`: fail on the code before, pass now. They read the source text, as their neighbours do | PASS |
| Whole renderer suite in the cloud: 4,687 passed, 1 skipped | PASS |
| Renderer typecheck | PASS |
| Test page, by eye, before and after | PASS |
| Review by a second agent, before the crosshair was added: the correction is right; its other findings are below | done |
| The application on Windows, a real restart included | PASS, see below |

No Rust file is changed.

## To check on Windows, after a rebuild

1. Add a signal rule that has marks on the open chart. Open a second tab with another symbol, then go back to the first. The marks show in both tabs.
2. Close the application and start it again. The marks are there.
3. Turn the volume profile on and change the tab. It stays on.
4. Choose the crosshair and change the tab. Its lines still follow the pointer.

Done on 26 December 2026 by an assistant on the owner's PC, in a portable build from `967f49c3` (SHA-256 begins `AE764D57`), on the owner's profile and workspace:

| No. | Result |
| --- | --- |
| 1 | PASS: the rule "Close crosses above 1300" drew one mark on AXISBANK and four on AEGISLOG, and the AXISBANK mark was there on return |
| 2 | PASS: after a restart the marks were on both charts |
| 3 | PASS on AXISBANK and SBIN |
| 4 | PASS on AXISBANK and SBIN |

Seen once during check 4, not explained: the active tab moved from the first AXISBANK tab to the second with no click on it known to the tester. It did not happen again. This change touches no code that chooses the tab.

## Found beside it, not changed

By reading only; each is older than this change.

- **The right margin** "normal" or "wide" can be drawn narrower on a new engine until the next move or zoom.
- **A chart can stay empty** in a rare case: two tabs that share the same bars, after the Daily arrangement of a weekly chart that is then set to daily as well.
- **A drawing that was selected** is not shown as selected on a duplicated tab.

## Backup and recovery

Backup in the cloud workspace: `backups/pre_opencode_changes_20261226_103340_signal_marks_after_restart`. To go back, revert the commit of this change; no saved data is touched.
