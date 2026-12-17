# RF1: fixes for review items 1-6 of PRs #252-#267 (17 December 2026 IST)

## Status

**Merged on `main @ 268b0c9`** (PR #268, 17 December 2026 IST). Implemented on branch `fix/eod-review-items-1-6` (cut from `main @ 31c9833`). Owner-approved ("Yes" to fixing items 1-6; "Branch and pull request"; "Install" for running the checks in the cloud copy), 17 December 2026. TypeScript/React only: no Rust, `ChartEngine.ts`, `Renderer.ts` or `ScaleManager.ts` edits.

**Backup:** none. The owner chose a cloud branch and pull request instead of editing on his PC, so `main` stays untouched until he merges.

## Fixes

1. **Minimizing a window kept no unsaved edits.** `FloatingWindow` returned nothing while minimized, so the dialog inside unmounted and its draft was lost. All 9 PW1-PW3 windows (Chart Patterns settings, Chart Settings, Indicator Settings, Drawing Properties, Compare, Custom Formula, Chart Layouts, Pattern Quick View, Series Settings) now pass `preserveChildrenWhenMinimized`: the window stays mounted and is hidden with `display: none`.
2. **Closing a minimized window from the tray left it unable to reopen.** The tray ✕ called `closeWindow` directly, so the host's open flag stayed set and the next open did nothing. `FloatingWindow` registers its `onClose` with `registerWindowCloseHandler` (`windowStore.ts`), and the tray calls `requestWindowClose`, which restores the window first (so an unsaved-changes question is visible) and then runs the host's close. Windows with no `onClose` close as before.
3. **Indicator Settings followed you to another tab.** In single-chart view the one `ChartCanvas` is reused across tabs, so the open window re-read the newly shown tab, and Save edited that tab (a duplicated tab has the same indicator ids). The window's target is now `{ tabKey, indicatorId }`: it shows the indicators, bars and scale overrides of the tab it was opened on, and Save / Remove pass that tab to `updateIndicator(indicator, tabId?)` / `removeIndicator(indicatorId, tabId?)` (new optional argument; without it the active tab is used, as before). The legend's ⚙ now opens the same chart-level window.
4. **Opening a window that is already open did nothing.** New `raiseOpenWindow(id)` restores a minimized window and brings it to the front. It is used by the Chart Settings, Drawing Properties, Indicator Settings, Series Settings and Chart Patterns ⚙ openers, by Quick View in the Scanner, and by `openCompareDialog`, `openLayoutManagerDialog` and `openCustomFormulaDialog` (`UI_STORE_WINDOW_IDS` holds those three ids; a test checks they match the components).
5. **"Show nested patterns" drew the same pattern twice.** The same pivots found at two swing sizes passed the nested check. Each candidate now carries `pivotKey` (scanner id plus pivot bar indices), and nested selection drops an entry with the same scanner and the same pivots, or the same pivot span, as one already chosen.
6. **Saved scan results were not refreshed.** `PATTERN_SCAN_RULESET_VERSION` is now 3 (MED01 / MED02 and MW01 add detections), so cached scans made before them are re-run. The ACP10 parity fixture hash is unchanged.

## Tests

- New `src/components/__tests__/reviewFixesItems1to6.test.tsx`: tray close through the host (restored first; plain close without a handler; an old handler can't remove a newer one), per-tab `updateIndicator` / `removeIndicator`, `raiseOpenWindow` and the three `uiStore` openers, nested de-duplication (synthetic, and sliding windows over the TCS daily fixture), the ruleset version, and source checks of the wiring.
- New `src/components/__tests__/floatingWindowKeepMinimizedReview1.test.tsx`: a minimized window with the flag keeps its contents (hidden); without it, renders nothing.
- Updated pinned source strings in `PatternQuickViewSliceB.test.tsx`, `indicatorPaneScaleStatusB23.test.tsx`, `patternSetsP2.test.tsx`, and the pinned version in `patternScanCacheACP10.test.ts`.

## Checks (agent, cloud copy, after `npm ci`)

- `npm run typecheck:renderer`: PASS
- `npm test`: PASS (361 files; 2,746 passed, 1 skipped)
- `npm run build:renderer`: PASS
- Rust: not changed, so no `rustfmt --check` or cargo run.
- On-screen check on Windows: not done (owner, after rebuilding the portable build).

## Owner acceptance on Windows (portable build from this branch or `main` after merge)

1. Open Chart Settings, change a value without saving, minimize it, restore it from the tray: the change is still there.
2. Open Indicator Settings, change a value, minimize, then press ✕ on its tray entry: the window comes back with the unsaved-changes question; after closing, the ⚙ opens it again.
3. Duplicate a chart tab, open an indicator's settings on the first tab, switch to the duplicate: the window still shows the first tab's values, and Save changes only the first tab.
4. With the Scanner open, click Quick View on a card while Quick View is already open: it comes to the front. Minimize Chart Settings and press its button again: it is restored.
5. Chart Patterns, Visible range mode with "Show nested patterns" on, TCS daily: no pattern is listed or drawn twice.
6. Run a pattern scan that was cached before this change: it re-runs once instead of loading the old results.

## Not fixed here

Review items 7-10, including item 10 (two duplicated tabs can share a window id). They are fixed in [RF2](2026-12-17_RF2_REVIEW_FIXES_ITEMS_7_10.md).
