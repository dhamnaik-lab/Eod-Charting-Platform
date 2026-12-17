# VS2: "Visible range (auto size)" Chart Patterns toolbar mode (17 December 2026 IST)

## Status

**Merged on `main @ 4083b5f`** (PR #262, 17 December 2026 IST). Implemented on branch `claude/vs2-visible-toolbar-mode` (cut from `origin/main @ 2b50155`, after VS1 #261). Item 3, stage 2 of 3, owner-approved ("Approve VS2, merge #261", 17 December 2026). TypeScript and React only. The agent ran no tests or builds.

## Change

- **Setting** (`toolbarPreferences.ts`, `ToolbarChartPatternSettingsDialog.tsx`):
  - new view mode `visible`, labelled "Visible range (auto size)" in the Mode list;
  - new optional preference `visibleShowNested` ("Show nested patterns", shown only in this mode). It is stored only when on, so existing saved settings and defaults are unchanged.
- **Scan:** new `src/features/chartPatterns/visibleScanToolbar.ts`, pure:
  - `runVisibleToolbarChartPatternScan` runs the VS1 `scanVisibleChartPatterns` on the chart's own display bars and viewport, with no history load and no worker;
  - it uses the toolbar's selected patterns, limited to the 12 the scan supports;
  - the Sensitivity floor (75 / 55 / 0) applies as the minimum quality, and the nested option as `allowNested`;
  - each result gets a one-episode `history`, as Pattern Map entries need.
  - `formatVisibleToolbarScanMessage` words the toast.
- **Toolbar** (`Toolbar.tsx`, no new hooks):
  - **Scan handler:** in this mode, a branch calls the helper, clears the single overlay, and shows every chosen pattern through `showScannerPatternMap` without `outlineOnly`, so each is drawn in full. The Pattern list, the stepper and Keep as drawing read those entries. A manual scan's drawings are cleared on a chart change as before (CP-1).
  - **Viewport key:** `resolveVisibleRangeKey` (first and last visible dates) is part of the scan plan's scope and a dependency of the existing auto-recognize effect. With Auto on, a pan or zoom rescans after the existing 150 ms debounce.
- **Source-loaded handler tests:** `ScannerChartRouting.test.ts` loads `handleRunChartPatternScan` from source with a fixed set of names. The handler therefore reads `activeVisibleRangeKey` only in Visible range mode, and the new helpers only inside that branch. The first owner run failed 10 of those tests with `activeVisibleRangeKey is not defined`; this fixes it without changing the test.
- **Scan plan:** `resolveToolbarChartPatternScanPlan` takes an optional third argument, the visible-range key. Only the `visible` mode uses it.

## Tests

- New `src/features/chartPatterns/__tests__/visibleToolbarModeVS2.test.ts`:
  - preference parsing (new mode, nested option, unchanged defaults);
  - the visible-range key and scan plan;
  - a scan of the real TCS bars returning full-drawing Pattern Map entries, including the Jul-Sep Double Bottom;
  - the sensitivity floor;
  - unsupported selections and missing bars;
  - the toast wording.
- The existing toolbar suites run in the owner's command: ACP03, CHIP01, P1 modes, P2 sets, chart routing.

## Not in this stage

VS3: an on-screen check in the portable app and threshold tuning.

## Backup

`backups/pre_opencode_changes_20261217_151544_VS2_visible_toolbar_mode` (`toolbarPreferences.ts`, `ToolbarChartPatternSettingsDialog.tsx`, `Toolbar.tsx`, `HANDOFF.md`, `NEXT_THREAD_PROMPT`).
