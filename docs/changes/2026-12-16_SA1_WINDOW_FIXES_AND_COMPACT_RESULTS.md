# SA-1: Window Fixes and Compact Scanner Results (16 December 2026 IST)

## Status

**Committed on `main`: SA-1 `a5ca7e3`, SA-2 `42b7a61`.** Each commit was made by the owner's chained command (typecheck plus the focused Vitest files below), which commits only when every step passes; the agent ran nothing. SA-1 seen on screen in the owner's rebuild; SA-2 awaits a rebuild. Branch
`claude/scanner-slice-a-layout-46b439`, cut from `origin/main @ fd151ac`. Owner-approved
slice A of four follow-up fixes (B card quick-view, C active-symbol universe and D startup
splash are not part of this change).

## Fix 8: a maximized window stayed maximized only until it was minimized (bug)

**Finding.** The tray (`WindowTray.tsx`) and the sidebar rail (`Sidebar.tsx`) un-minimized a
window with `restoreWindow`, which also clears `isMaximized` and puts back `previousBounds`.
So maximize, minimize, click the tray badge: the window came back un-maximized.

**Change.** `src/store/windowStore.ts` has a new `unminimizeWindow(id)` that only clears
`isMinimized` (bounds, `isMaximized` and `previousBounds` are kept). The tray and the sidebar
rail use it. The title-bar Restore/Maximize button and the title-bar double-click still use
`restoreWindow` / `maximizeWindow` unchanged.

## Fix 4: compact title bar for every store-managed floating window

`src/components/FloatingWindow.tsx`: header padding `8px 12px` to `3px 8px`, title 13px to
12px, action buttons 24px to 22px (padding `0 6px`). Header height about 41px to about 29px
(3 + 22 + 3 + 1px border). Drag, double-click maximize, keyboard move and resize, and every aria
label are unchanged. The drag clamp (`viewportHeight - 40`) is unchanged; it still keeps the
title bar reachable.

## Fix 5: everything above the cards on one row

`src/components/ScannerWindow.tsx`, Results section:

- One wrapping toolbar row (`data-testid="scanner-results-toolbar"`, `resultsToolbarStyle`):
  stage chips, Table View / Chart Cards, S / M / L, Filters dropdown, Reset filters, a
  **Pattern Map** button (shows "Pattern Map •" while a map is on the chart), a **Statistics**
  button, a **⚠ N** data-warnings badge, then "Showing X of Y matches" and the price basis.
- The Pattern Map controls (Update / Hide / visible geometry), the Statistics panel and the
  warnings list open below the toolbar only when their button is toggled; all three are
  collapsed by default (new state `patternMapPanelOpen`; existing `patternStatsExpanded`,
  `warningsExpanded`). The tools row (`resultsToolsRowStyle`) is rendered only when a panel
  is open.
- Results column gap 12 to 8px; stage strip gap 8 to 4px.
- The one-line status line above (LA-1) is unchanged. The second header line (watchlist /
  active chart) is unchanged.

Expected height above the cards at 1080p: the toolbar is one 28-30px row (two if the window
is narrow) instead of about 330px. Not measured; see risks.

## Fix 6: fixed pagination bar; only the cards scroll; more cards per page

`src/components/PatternChartCardGrid.tsx`:

- The wrapper no longer scrolls (`overflow: hidden`). The top "Cards 1–12 of N · Per page ·
  Prev / Next" bar sits above a new scroll container (`data-testid="pattern-card-scroll"`)
  that holds the grid and the bottom pagination bar. The scroll container is keyed by page, so
  a new page starts at the top.
- `PatternCardPageSize` is `12 | 24 | 48 | 96`; new `PATTERN_CARD_PAGE_SIZES`,
  `DEFAULT_PATTERN_CARD_PAGE_SIZE` (12) and `normalizePatternCardPageSize` (unknown values,
  including the old 20, fall back to 12). The Per page select lists the four sizes.
- `ScannerWindow.tsx` defaults to `DEFAULT_PATTERN_CARD_PAGE_SIZE`. The page size is not
  persisted anywhere else.

**Finding (needed for 48 / 96).** Card bars are hydrated per page into the shared bar cache,
capped at `SHARED_BAR_CACHE_MAX_ENTRIES` (64) with oldest-first eviction. A 96-card page would
evict its own bars and hydrate again in a loop. The card-hydration merge now refreshes the
current page's cached entries and uses `max(64, page size)` as the cap. Hydration stays per
page and still only loads the page's missing symbols. The statistics hydration path is
unchanged.

## Tests

- New `src/store/__tests__/windowStoreUnminimizeSA1.test.ts`: maximize, minimize,
  unminimize stays maximized; a normal window keeps its bounds; Restore still un-maximizes;
  tray and sidebar call `unminimizeWindow`.
- New `src/features/scanner/__tests__/scannerSA1CompactResults.test.ts`: page sizes and
  normalisation, 24 cards rendered for page size 24, pagination bar outside the scroll
  container, cache cap source check, one toolbar holding every control test id with the
  panels collapsed by default, compact title-bar styles.
- Updated `src/components/__tests__/PatternChartCardsACP06B2.test.ts` (deliberate): the
  Per page change now selects 24 instead of 20.
- Checked against the edits (source-text assertions still hold): `dailyScanSL1LayoutLA1`,
  `dailyScanDS1`, `nativeScannerParityNS01` (Pattern Map block before the Statistics block,
  no `<select` between them), `ScannerRawPricesLabel` ("matches" then the price-basis label
  within 600 characters), `patternScannerDashboardACP06B1`, `outcomeStatsACP09`,
  `recognizerControlsAndBreakdownsACP05C_09B`, `floatingWindowKeyboard`,
  `corporateActionManualCheckpointCorrection`, `windowStoreViewport`.

## Files changed

- `src/store/windowStore.ts`
- `src/components/WindowTray.tsx`
- `src/components/Sidebar.tsx`
- `src/components/FloatingWindow.tsx`
- `src/components/ScannerWindow.tsx`
- `src/components/PatternChartCardGrid.tsx`
- `src/components/__tests__/PatternChartCardsACP06B2.test.ts`
- `src/store/__tests__/windowStoreUnminimizeSA1.test.ts` (new)
- `src/features/scanner/__tests__/scannerSA1CompactResults.test.ts` (new)
- `docs/changes/2026-12-16_SA1_WINDOW_FIXES_AND_COMPACT_RESULTS.md` (new)

## Intentionally not changed

- `FAQDialog.tsx` keeps its own `restoreWindow` usage; the title-bar Restore/Maximize
  behaviour; `FloatingDialogShell` / `useDraggableFloatingWindow` dialogs (they have their
  own headers and were not in scope).
- The Run, Daily, Alerts and Library tabs; the shared `filterBarStyle`, `primaryButtonStyle`
  and `dailyPresetButtonStyle`; the table layout; card ordering and sizes; the Statistics
  content; `miniChartCardGeometry.ts` (the 64-entry default cap).
- Rust, slices B, C and D, `HANDOFF.md`, `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md`.

## Risks to watch

- Toolbar height at 1080p is an estimate; with seven stage chips plus all controls it may
  wrap to two rows in a non-maximized Scanner window.
- When the Scanner window is shorter than about 520px the Results column itself still
  scrolls (the cards area keeps its 420px minimum), and the pagination bar scrolls with it.
- Pages of 96 cards render 96 SVG mini charts and load up to 96 symbols' bars one after
  another; expect a slower first paint for those pages.
- Remounting the card scroll area per page re-creates the cards on page change (intended, to
  reset the scroll position).

## Validation (owner, PowerShell 7, from the worktree)

```powershell
Set-Location "E:\TA Projects\EOD Charting Platform\.claude\worktrees\scanner-slice-a-layout-46b439" && npm.cmd run typecheck:renderer && npx.cmd vitest run src/store/__tests__/windowStoreUnminimizeSA1.test.ts src/store/__tests__/windowStoreViewport.test.ts src/features/scanner/__tests__/scannerSA1CompactResults.test.ts src/components/__tests__/PatternChartCardsACP06B2.test.ts src/features/scanner/__tests__/dailyScanSL1LayoutLA1.test.ts src/features/scanner/__tests__/dailyScanDS1.test.ts src/features/scanner/__tests__/nativeScannerParityNS01.test.ts src/features/scanner/__tests__/patternScannerDashboardACP06B1.test.ts src/components/__tests__/ScannerRawPricesLabel.test.ts src/features/chartPatterns/__tests__/outcomeStatsACP09.test.ts src/features/chartPatterns/__tests__/recognizerControlsAndBreakdownsACP05C_09B.test.ts src/components/common/__tests__/floatingWindowKeyboard.test.ts src/plugins/india-ca/corporateActions/__tests__/corporateActionManualCheckpointCorrection.test.tsx src/components/__tests__/ScannerWindowLifecycleACP06.test.ts src/components/__tests__/ScannerWatchlistActionACP06B3.test.ts src/features/scanner/__tests__/patternScanCacheACP10.test.ts && git add src/store/windowStore.ts src/components/WindowTray.tsx src/components/Sidebar.tsx src/components/FloatingWindow.tsx src/components/ScannerWindow.tsx src/components/PatternChartCardGrid.tsx src/components/__tests__/PatternChartCardsACP06B2.test.ts src/store/__tests__/windowStoreUnminimizeSA1.test.ts src/features/scanner/__tests__/scannerSA1CompactResults.test.ts docs/changes/2026-12-16_SA1_WINDOW_FIXES_AND_COMPACT_RESULTS.md && git commit -m "fix(ui): SA-1 keep maximized windows after minimize, compact title bar, one-row Scanner results toolbar, fixed card pagination with 12/24/48/96 per page" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

The portable build script refuses any root other than `E:\TA Projects\EOD Charting Platform`,
so the rebuild runs from the primary checkout once the commit is there (merge the PR and pull,
or fast-forward that checkout's branch to `claude/scanner-slice-a-layout-46b439`).

## Backup

`backups\pre_opencode_changes_20261216_105117_sa1_window_fixes_compact_results` in the
worktree (the seven pre-existing files in scope).

## SA-2 follow-up: Results compaction (owner-approved after the SA-1 rebuild)

**Finding (owner screenshot of the SA-1 build, 1080p).** About 245px sat above the first card
(status line plus watchlist / active-chart line, the toolbar, "Showing … matches" wrapped to a
third line, the card frame and its pagination bar), about 23% of the screen. Committed SA-1 is
`a5ca7e3`.

**Change.**

- `ScannerWindow.tsx`: on the Results tab the header shows only the one-line status (the
  watchlist / active-chart line is hidden there; other tabs unchanged). The Results tab uses
  `resultsWorkspaceStyle` (padding `8px 10px`, gap 6) instead of 16 / 12. Stage chips padding
  `3px 8px`.
- The card pagination ("Cards 1–96 of 264 · Per page · Prev · Page · Next") moved onto the
  right end of the Results toolbar (`<PatternCardPagination position="toolbar">`,
  `data-testid="scanner-card-pagination"`); the page is computed once (`cardPagination`) and
  shared with card hydration.
- `PatternChartCardGrid.tsx`: the bar is now `renderPatternCardPagination` /
  `PatternCardPagination` (positions top, bottom, toolbar); new prop `showTopPagination`
  (default true). With `false` the grid drops its top bar and frame. The bottom bar at the end
  of the scrolled cards stays.

**Expected** about 110-130px above the cards at 1080p (status line plus a toolbar that wraps to
two rows); not measured.

**Tests.** `scannerSA1CompactResults.test.ts` adds the SA-2 checks (bare grid, toolbar
pagination test ids, toolbar wiring, header and padding source checks). Existing grid tests
use the default top bar and are unchanged.

**SA-2 backup.** `backups\pre_opencode_changes_20261216_113214_sa2_results_compaction`.

**SA-2 validation (owner).**

```powershell
Set-Location "E:\TA Projects\EOD Charting Platform\.claude\worktrees\scanner-slice-a-layout-46b439" && npm.cmd run typecheck:renderer && npx.cmd vitest run src/features/scanner/__tests__/scannerSA1CompactResults.test.ts src/components/__tests__/PatternChartCardsACP06B2.test.ts src/features/scanner/__tests__/dailyScanSL1LayoutLA1.test.ts src/features/scanner/__tests__/dailyScanDS1.test.ts src/features/scanner/__tests__/nativeScannerParityNS01.test.ts src/features/scanner/__tests__/patternScannerDashboardACP06B1.test.ts src/components/__tests__/ScannerRawPricesLabel.test.ts src/features/chartPatterns/__tests__/outcomeStatsACP09.test.ts src/components/__tests__/ScannerWatchlistActionACP06B3.test.ts src/features/scanner/__tests__/patternScanCacheACP10.test.ts && git add src/components/ScannerWindow.tsx src/components/PatternChartCardGrid.tsx src/features/scanner/__tests__/scannerSA1CompactResults.test.ts docs/changes/2026-12-16_SA1_WINDOW_FIXES_AND_COMPACT_RESULTS.md && git commit -m "fix(scanner): SA-2 compact Results header, padding and toolbar card pagination" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
