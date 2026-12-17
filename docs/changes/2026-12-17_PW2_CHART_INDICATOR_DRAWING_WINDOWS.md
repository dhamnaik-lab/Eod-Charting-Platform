# PW2: Chart Settings, Indicator Settings and Drawing Properties as full windows (17 December 2026 IST)

## Status

**Merged on `main @ 853bce4`** (PR #265, 17 December 2026 IST). Implemented on branch `claude/item4-batch2-windows` (cut from `origin/main @ 28482ac`). Item 4, batch 2, owner-approved ("Approve batch 2", 17 December 2026). TypeScript and React only. The agent ran no tests or builds.

## Change

The approach is the same as PW1. Each popup opens in the app's `FloatingWindow`, so it can be dragged, resized, minimized to the tray, maximized and closed, and Escape still closes it. None of them blocks the chart any more.

- **Shared helper (`common/registeredWindow.ts`):**
  - `openRegisteredWindow` registers the window once per session, opens and focuses it, and returns the cleanup that closes it. It uses store actions, not store hooks.
  - It can start from saved bounds and report moves and resizes (not while maximized) through `onBoundsChange`.
  - `resolveRegisteredWindowBounds` centres a new window, honours saved bounds (a negative x / y means centred) and keeps the minimum size.
- **Chart Settings (`ChartSettingsWindow.tsx`):**
  - one window per chart (`chart-settings:<tab id>`), 920×700, minimum 640×420, opened centred;
  - the window's close button and Escape discard the draft, as Cancel did; OK applies it.
  - `ChartSettingsDialog` gains `embedded`: no backdrop or own title bar, and its own focus hook is off (`useDialogFocus(dialogRef, onClose, true, !embedded)`). Ctrl+Enter still applies the draft.
- **Drawing Properties (`DrawingPropertiesWindow.tsx`):**
  - one window per chart (`drawing-properties:<tab id>`), 720×620, minimum 560×420;
  - it starts from, and keeps saving to, the existing `eod.chart.drawing-properties.bounds.v1`;
  - the window's close button and Escape discard the edit, as Cancel did; Save applies it.
  - `ChartDrawingPropertiesDialog` gains `embedded`: no backdrop, own drag or resize, and the focus hook is off. The kind title ("Trend Line Properties") stays at the top of the window.
- **Indicator Settings (`IndicatorSettingsWindow.tsx`):**
  - one window per indicator (`indicator-settings:<indicator id>`), titled "<Indicator> Settings", 460×560, minimum 400×360;
  - its position is saved under the existing `eod-chart.floating-pos.indicator-settings.v1`.
  - `IndicatorSettingsDialog` gains `embedded` and `closeRequestRef`. The window's close button calls the dialog's guarded close, so unsaved changes still ask "Discard unsaved indicator changes?". Escape is still handled by the dialog first, through the same guard.
  - When embedded the dialog does not trap Tab, and its own drag header is hidden.
- **Hosts:** `ChartCanvas.tsx` renders `ChartSettingsWindow` and `DrawingPropertiesWindow`; `ChartPriceLegendOverlay.tsx` and `ChartPaneControlsOverlay.tsx` render `IndicatorSettingsWindow`.
- **Stand-alone dialogs:** all three are unchanged when not embedded.

## Tests

- New `src/components/__tests__/popupWindowsPW2.test.tsx`:
  - window bounds (centred, saved, minimum);
  - open, move reporting (not while maximized) and close;
  - unique window ids;
  - embedded Indicator Settings markup and its guarded close;
  - the wiring in the chart and the overlays;
  - the stand-alone dialogs kept, with their focus traps switched off when embedded.
- `chartSettingsDraftF14.test.ts`: the new focus-hook call and the `<ChartSettingsWindow` call site.
- `studyAsSourceUiB13.test.tsx` mocks `FloatingWindow` as a pass-through. It renders the overlays on the server, where the window store has no windows.

## Risks

- **Drafts while the chart changes:** the windows no longer block the chart, so the chart can change while a draft is open. Drafts still apply only on OK / Save.
- **Saved positions:** they are now relative to the app window, not to the chart area. A position saved earlier may open slightly offset once.

## Backup

`backups/pre_opencode_changes_20261217_170515_PW2_batch2_windows` (inside the worktree).
