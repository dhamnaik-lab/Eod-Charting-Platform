# AD2: Auto Draw button, preview and panel (17 December 2026 IST)

## Status

**Implemented on branch `claude/ad2-auto-draw-ui`**, cut from `claude/ad1-auto-draw-engine @ 3b08fb6` (PR #255), so it needs AD1 merged first. Owner-approved design ("Approve AD2", 17 December 2026). Renderer only; no Rust, database, settings or storage change. The agent ran no tests, builds or app runs; the owner runs the chained command. Awaits the owner's portable rebuild for an on-screen check.

## Behaviour

1. **Auto Draw** on the toolbar, after Candles, runs the AD1 engine on the active tab's visible bars (the displayed bars, so adjusted prices when loaded).
2. The result shows as a **preview**: dashed, locked copies with the id prefix `autodraw-preview:`, not saved.
   - Their right-click menu closes at once, the same as for any id not in the tab's drawings.
   - They are left out of the chart menu's drawing list.
   - Delete does nothing to them: they are not tab drawings, and the existing delete handler is unchanged.
3. A **panel** at the bottom-left of the chart shows:
   - the summary;
   - a checkbox per found group with its count; unticking a group hides it from the preview;
   - **Apply all (N)**, **Apply selected (n)** and **Cancel ✕**.
4. **Apply** adds the items as normal, unlocked drawings through `addDrawing`, the same path as "Keep as drawing", and shows a toast.
5. **The preview closes** on:
   - Escape, which is ignored when a modal is open or a control already handled the key;
   - Cancel, or clicking Auto Draw again;
   - another active tab;
   - a different bar array for the tab (new data, timeframe or price basis).
6. Under 30 bars, the toast reads "Auto Draw needs at least 30 bars."

## Files

- New `src/features/autoDraw/preview.ts`:
  - `AutoDrawPreviewState`, `createAutoDrawPreview`, `buildAutoDrawPreviewDrawings`;
  - `autoDrawItemsForGroups`, `autoDrawGroupCounts`, `isAutoDrawPreviewDrawingId`;
  - exported from `index.ts`.
- `src/store/uiStore.ts`: `autoDrawPreview` with `showAutoDrawPreview`, `setAutoDrawPreviewGroups` and `clearAutoDrawPreview`.
- New `src/components/AutoDrawButton.tsx`: store selectors only, no React state hooks.
- `src/components/Toolbar.tsx`: one import and one `<AutoDrawButton … />` line. No new hooks, so the CHIP01 and ACP03 harness slot order is unchanged.
- New `src/components/AutoDrawPanel.tsx`.
- `src/components/ChartCanvas.tsx`:
  - the preview selectors;
  - the preview drawings added to `renderDrawings`;
  - the effect that closes the preview on another tab or different bars;
  - `applyAutoDraw`;
  - preview ids left out of the chart menu's drawing list;
  - the panel render.

  The first version also closed the preview from `deleteDrawingOrScannerOverlay`. That broke `ScannerOverlayRemoval.test.ts`, which loads that function from source with a fixed set of dependencies, so it was taken out and the function stays as it was.

## Tests

New `src/components/__tests__/AutoDrawAD2.test.tsx`:
- the INFY 2026 preview: 237 bars, nearest support 981.40, every found group ticked;
- the too-few-bars message;
- preview drawings: only ticked groups, locked, dashed, prefixed ids, with the applied items unlocked under their own ids;
- the uiStore actions;
- the panel markup: group counts, Apply all / Apply selected, Cancel;
- the source wiring: the Toolbar line, a hook-free button, ChartCanvas preview / apply / menu filter, and the delete handler unchanged.

The owner's run also covers the toolbar harnesses (CHIP01, ACP03, B17), the ChartCanvas-related tests, and the chunk and boundary checks.

## Limits

- Undo removes applied drawings one at a time.
- Escape is ignored while the chart canvas itself has focus, because the chart's own Escape handler marks the key handled. Cancel and the button still work.
- Colours are fixed, not theme-aware.
- Not checked on screen until the owner's portable rebuild.

## Backup

`backups/pre_opencode_changes_20261217_120257_ad2` (`uiStore.ts`, `Toolbar.tsx`, `ChartCanvas.tsx`; inside the worktree).
