# P4: `<details>` Dropdowns Close on Outside Click or Escape (16 December 2026 IST)

## Status

**Implemented on branch `claude/details-dropdown-outside-click-8ace2a`** (worktree off `main @ 89f3b38`). Owner-approved design ("Approve, include CA"), owner review point 10. The agent ran no tests, builds or app runs; the owner runs the chained typecheck + focused Vitest + commit command. Awaits the owner's rebuild for an on-screen check.

## Finding

The Scanner window's dropdowns were plain `<details>` elements, so they stayed open until their own header was clicked again: Watchlists (Run tab, Daily Scan, Pattern Scanner, alert/watch form), the Scanner multi-select, and the Results **Filters** dropdown. The Corporate Actions **Fetch dates only** popup had the same problem. The Corporate Actions Actions and Types menus already closed on outside click, Escape and Tab-out.

## Change

- New `src/components/DismissibleDetails.tsx`: a drop-in `<details>` for popup dropdowns. It passes every prop through and renders a plain `<details>`. While open:
  - a pointer press outside closes it; presses inside (ticking a multi-select checkbox, editing a filter) keep it open, and opening another dropdown closes this one;
  - Escape closes it and returns focus to its summary. The listener runs in the document capture phase and calls `preventDefault()`/`stopPropagation()`, so the surrounding window or dialog (`useDialogFocus` ignores `defaultPrevented` keys) stays open. Ignored during IME composition;
  - keyboard focus moving to another element outside closes it; focus leaving the window does not.
  - Listeners are attached only while the dropdown is open. The decision logic is the pure, exported `detailsDismissDecision`.
- `src/components/ScannerWindow.tsx`: the six dropdown `<details>` tags became `<DismissibleDetails>` (tag rename only; styles, `data-testid` and contents unchanged).
- `src/plugins/india-ca/corporateActions/workspace/CorporateActionClassicWorkspace.tsx`: **Fetch dates only** uses `<DismissibleDetails>`. The Actions and Types menus are unchanged.

## Not changed

Inline disclosure sections stay plain `<details>` (Corporate Actions evidence and diagnostics, identity receipts, Import CSV panels, Official Holidays, Nifty history review): they expand in place and must not close on outside clicks. No style, layout or Rust change.

## Tests

- New `src/components/__tests__/DismissibleDetailsP4.test.tsx`: decision table (outside/inside press, Escape, handled or composing Escape, focus out to an element / inside / out of the window, closed state), static render passes props and children through as a plain `<details>`, and source checks that `ScannerWindow.tsx` has no bare `<details>` and uses the component for the five multi-selects and the Filters dropdown, and that the CA Fetch dates only popup uses it.
- Existing source checks in `dailyScanSL1LayoutLA1.test.ts` and `scannerSA1CompactResults.test.ts` look up `data-testid="scanner-results-filters"`, which is unchanged.

## Watch on screen

- Results **Filters**: choosing an option in one of its `<select>` fields must not close the dropdown.
- Escape with a dropdown open closes only the dropdown, not the Scanner or Corporate Actions window.

## Backup

`backups/pre_opencode_changes_20261216_174615_P4-details-dismiss` (in the worktree): `ScannerWindow.tsx`, `CorporateActionClassicWorkspace.tsx`, `HANDOFF.md`, `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md`, the 16 December session handoff.
