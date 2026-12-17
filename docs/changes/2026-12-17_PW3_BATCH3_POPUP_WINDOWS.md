# PW3: Compare, Custom Formula, Chart Layouts, Pattern Quick View and Series Settings as full windows (17 December 2026 IST)

## Status

**Merged on `main @ 64daafe`** (PR #266, 17 December 2026; branch `claude/item4-batch3-windows-43fd1b` from `origin/main @ 853bce4`). Item 4, batch 3 (the last), owner-approved ("Approve batch 3"). TypeScript and React only. The agent ran no tests or builds.

**Validation:** owner's Windows run: `npm run build:renderer` PASS, `npm run typecheck:renderer` PASS, 11 focused Vitest files 148/148 PASS. GitHub "Renderer tests, typecheck, build" PASS. The B13 test prints a `NaN` `left` style warning from `ChartPriceLegendOverlay` (not from this change; tests pass).

## Design audit (read-only)

| Popup | Host | Close semantics before | Tests touching it |
|---|---|---|---|
| Compare | `Toolbar.tsx` | ×, Cancel, Escape, backdrop → clear search + close; Add closes | CHIP01 / ACP03 mocks |
| Custom formula | `Toolbar.tsx` (add), `ChartPriceLegendOverlay.tsx` and `ChartPaneControlsOverlay.tsx` (edit) | ×, Cancel, Escape, backdrop → discard; no guard | `ChartPriceLegendOverlay.test.tsx` (stand-alone modal markup), CHIP01 / ACP03 mocks |
| Layout manager | `RootApp.tsx` (lazy) | ×, backdrop; Load closes; no Escape; blocking delete confirmation | `lazyToolBoundary.test.tsx`, `themeSystemAudit.test.ts` |
| Pattern quick view | `ScannerWindow.tsx` (portal) | ✕, Escape, backdrop; Open Chart closes; ← / → step | `PatternQuickViewSliceB.test.tsx` |
| Series settings | inline in `Sidebar.tsx` | × discards, Apply saves; no Escape | none |

None needed to stay blocking. The Chart Layouts "Delete Layout" confirmation stays blocking (confirmation rule).

## Change

Same pattern as PW1 / PW2: each dialog gains `embedded` (no backdrop, own title, close button, `role="dialog"` / `aria-modal` or Tab trap; any own `useDialogFocus` is passed `open=false`, keeping the hook order). A small wrapper opens it in a `FloatingWindow` from one `useEffect` through `openRegisteredWindow` (no store hooks). The stand-alone dialogs are unchanged.

- **Compare (`CompareOverlayWindow.tsx`):** window `compare-overlay`, "Compare", 860×600, minimum 620×420. The window's close and Escape go through `closeRequestRef` → the dialog's `handleClose`, so the symbol search is still cleared.
- **Custom Formula (`CustomFormulaWindow.tsx`):** window `custom-formula:new` (add) or `custom-formula:<indicator id>` (edit), titled by `customFormulaDialogTitle` ("Add Custom Formula" / "Custom Formula Settings"), 760×640, minimum 560×420. Closing discards the draft, as Cancel does. All three hosts render the window. The Toolbar still closes the add window when the chart tab changes.
- **Chart Layouts (`LayoutManagerWindow.tsx`):** window `layout-manager`, "Chart Layouts", 480×520, minimum 380×320. `RootApp` keeps the lazy name `LazyLayoutManagerDialog` and now loads the window. The window's close and Escape (new) go through `closeRequestRef`: an open delete confirmation is cancelled first, otherwise the window closes. Load still closes it.
- **Pattern Quick View (`PatternQuickViewWindow.tsx`):** window `pattern-quick-view`, "Pattern Quick View", 1000×660, minimum 640×420. `PatternQuickViewPanel` gains `embedded` (drops the modal marker and its own ✕; Prev / Next stay). The window is portalled to the page body, as the old popup was, so it is not stacked inside the Scanner window; its mouse-downs stop at the portal so they do not bring the Scanner to the front. The panel takes focus one tick after opening, so ← / → step through results at once (the window's title bar, which gets first focus, would otherwise move the window).
- **Series Settings (`SymbolSeriesSettingsWindow.tsx`):** window `symbol-series-settings`, "Series Settings", 320×520, minimum 280×320, first opened at x 44, y 86 (where the popup was). The sidebar keeps the draft, Reset and Apply; the panel's own header and × are removed (the window has them). The window is rendered outside the collapsed-sidebar content, so sidebar auto-hide does not close it. Close and Escape (new) discard the draft.
- **Harness:** CHIP01 and ACP03 mock `@/components/CustomFormulaWindow` and `@/components/CompareOverlayWindow` as null. No hooks or default React import were added to `Toolbar.tsx`.

## Tests

- New `src/components/__tests__/popupWindowsPW3.test.tsx`: window ids and titles; embedded markup for Compare, Custom Formula, Chart Layouts and the quick view (no modal marker or own close button); the guarded closes for Compare and Chart Layouts; host wiring (Toolbar, both overlays, RootApp, Scanner, Sidebar); the quick-view portal and focus; the stand-alone quick view keeps its modal markup.
- Unchanged and in the owner's run: `ChartPriceLegendOverlay`, `ChartPaneControlsOverlay`, `PatternQuickViewSliceB`, `lazyToolBoundary`, `themeSystemAudit`, `popupWindowsPW2`, CHIP01, ACP03.

## Risks

- **Compare follows the active tab:** it no longer blocks the chart, so switching tabs while it is open adds to the new active tab.
- **Shared search results:** Compare and the Command Palette share the chart store's search results.
- **New Escape:** Chart Layouts and Series Settings now close on Escape.
- **Window order:** clicking the Scanner brings it in front of the quick view.

## Backup

`backups/pre_opencode_changes_20261217_172729_PW3_batch3_windows` (inside the worktree).
