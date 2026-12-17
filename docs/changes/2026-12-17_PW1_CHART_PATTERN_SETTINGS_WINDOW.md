# PW1: popup audit, and the Chart Patterns settings as a full window (17 December 2026 IST)

## Status

**Merged on `main @ 28482ac`** (PR #264, 17 December 2026 IST). Implemented on branch `claude/item4-popup-windows` (cut from `origin/main @ cc3be20`). Item 4, batch 1, owner-approved ("Approve batch 1", 17 December 2026). TypeScript and React only. The agent ran no tests or builds.

## Audit (read-only)

- **Already full windows (`FloatingWindow.tsx`, 17):** About, Alert Manager, Binary EOD Parity, FAQ, Import CSV, Indicator Picker, Keyboard Shortcuts, Merge Symbols, Quote Editor, Recent Databases, Scanner, Settings, Signal Settings, Watchlist Manager, Bhavcopy Download, Official Watchlist Import, and the Corporate Actions window.
- **Convert (9), in batches:**
  1. Chart Patterns settings (this change).
  2. Chart settings, Indicator settings, Drawing properties.
  3. Compare overlay, Custom formula, Layout manager, Pattern quick view, Symbol series settings (`Sidebar.tsx`).
- **Keep as blocking dialogs or popovers:**
  - `useActionConfirmation` confirmations, `CloseBlockedBySaveDialog`, `DeleteDatabaseDialog`, `WatchlistDialogs`;
  - the Corporate Actions host and classic-workspace dialogs, which are in the approval flow;
  - Command Palette, the pattern stepper (`HistoricalPatternExplorer`), the Market Movers filter popover, dropdowns and toasts.
- **Unused:** `common/FloatingDialogShell.tsx` (not changed).

## Change

- **New `src/components/ToolbarChartPatternSettingsWindow.tsx`:**
  - registers window `chart-pattern-settings` ("Chart Patterns Settings", 680×560, minimum 520×360, centred) and opens it on mount;
  - closes it in the window store on unmount;
  - renders `<FloatingWindow>` around the settings.
  - `openChartPatternSettingsWindow(store, viewport)` registers and opens the window through the store's actions (not store hooks) and returns the cleanup. The component only calls it from one `useEffect`.
  - The window can be dragged, resized, minimized to the window tray, maximized and closed, and Escape still closes it. It no longer blocks the chart. Size and position are kept for the session.
- **`ToolbarChartPatternSettingsDialog.tsx`:** new `embedded` prop. When embedded:
  - no backdrop, no own title bar or close button, and no `role="dialog"` / `aria-modal`;
  - its own `useDialogFocus` is switched off (`useDialogFocus(dialogRef, onClose, true, !embedded)`), so Escape is handled once, by the window. The hook order is unchanged for the Toolbar test harnesses.
  - The stand-alone (non-embedded) dialog is unchanged.
- **`Toolbar.tsx`:** renders `ToolbarChartPatternSettingsWindow` instead of the dialog. No new hooks in `Toolbar.tsx`.

**Unchanged:**
- "Scan Active Chart" still closes the settings, then scans.
- Auto-recognize still waits while the settings are open, including while minimized.

## Harness note (first owner run)

The CHIP01 Toolbar harness calls components as plain functions while it searches the tree, and it opens the settings. A zustand store hook in the new window component (and in `FloatingWindow`) failed there with "Invalid hook call", failing 4 CHIP01 tests. Fixes:
- the window component uses no store hooks;
- CHIP01 and ACP03 mock `@/components/FloatingWindow` as a pass-through (children only).

The first P2 window test rendered the window on the server, where the window store gives its empty initial state, so the markup was empty. It now checks the window store directly through `openChartPatternSettingsWindow`.

## Tests

`src/features/scanner/__tests__/patternSetsP2.test.tsx`:
- the Toolbar renders the window;
- the focus-hook call;
- the embedded markup (no backdrop, modal marker or close button; settings present);
- the window opens in the store (title, 680×560 centred, minimum 520×360) and closes on cleanup;
- reopening keeps a moved position;
- the window wraps the embedded settings.

ESC01 and P1 are unchanged and run in the owner's command.

## Backup

`backups/pre_opencode_changes_20261217_164643_PW1_chart_pattern_settings_window` (inside the worktree).
