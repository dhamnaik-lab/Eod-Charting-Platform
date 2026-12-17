# ESC01: Escape closes the Chart Patterns settings window (17 December 2026 IST)

## Status

**Implemented on branch `claude/cranky-dirac-b15cc7`** (cut from `origin/main @ f67931f`). Owner-approved design, including the optional Escape-cancels-naming change. Renderer only; no Rust, settings, storage key, layout or scan change. The agent ran no tests, builds or app runs; the owner runs the chained build + typecheck + focused Vitest + commit command. Awaits the owner's rebuild for an on-screen check.

## Finding

The owner's 17 December 2026 test of portable build `20261217.013322` showed that only the × button closed the toolbar's Chart Patterns settings window (⚙ next to Chart Patterns). Escape did nothing. The older dialog in `Toolbar.tsx` never handled Escape either, so this is an improvement, not a regression fix. The window's `role="dialog"` element had no `aria-modal`, so the shared `topModal()` did not see it.

## Change

- `src/components/ToolbarChartPatternSettingsDialog.tsx`:
  - Uses the shared `useDialogFocus(dialogRef, onClose)` hook (as `PatternQuickView`, `ChartSettingsDialog` and others do). Escape closes the window, and focus returns to the ⚙ button that opened it. The hook ignores Escape that is already `defaultPrevented` or composing. Native `<select>` popups handle Escape themselves, so it never reaches the page.
  - The outer `role="dialog"` element gets `ref={dialogRef}` and `aria-modal="true"`, like every other modal in the app.
  - The new hooks come after the five `useState` calls, so the CHIP01 and ACP03 Toolbar test harnesses (slot-cursor `react` mocks) keep their slot order.
  - In the set-name field (Save as new set / Rename), Escape cancels naming (`preventDefault()` + close the name field). The window stays open.
- Side effects that come with the shared hook: on open, focus moves to the window's first control (the × button), and Tab cycles inside the window.

## Tests

- New `src/components/__tests__/ToolbarChartPatternSettingsEscapeESC01.test.ts`. It stubs the `react` hooks and uses a minimal fake `document`, `HTMLElement` and `getComputedStyle`, because Vitest runs in Node. It checks four things:
  - the window is `aria-modal` and its ref is the hook's ref;
  - Escape calls `onClose`, and cleanup returns focus to the opener;
  - Escape that is already handled or composing, and other keys, do not close the window;
  - Escape in the set-name field cancels naming.
- `src/features/scanner/__tests__/patternSetsP2.test.tsx`: the markup has `aria-modal="true"`, and a source check confirms the hook is wired after the last `useState`.
- The CHIP01, ACP03 and toolbar modes P1 tests are unchanged; the owner's command runs them.

## Backup

`backups/pre_opencode_changes_20261217_022252_esc01` (dialog and P2 test, inside the worktree).

## Remaining acceptance

- Owner's chained command passes and commits.
- On-screen check after the owner's portable rebuild:
  - Open ⚙ and press Escape: the window closes, and focus is back on ⚙.
  - In Save as new set, Escape closes only the name field.
  - With a select's popup open, Escape closes only the popup.
