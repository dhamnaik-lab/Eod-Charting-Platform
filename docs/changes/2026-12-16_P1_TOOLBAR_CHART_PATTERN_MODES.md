# P1: Toolbar Chart Patterns Modes (16 December 2026 IST)

## Status

**Merged on `main` as `401012a` (PR #244; branch commits `840d93c` and `16461e2`).** Owner-run typecheck and 10 + 6 Vitest files (90 and 38 passed) before the commits. PR #244's first renderer CI run failed 7 tests in `ToolbarChartPatternChipCHIP01.test.tsx`, which the agent had missed; `16461e2` fixed it and the re-run passed. The agent ran nothing. Not yet seen in a rebuilt app. Owner-approved
P1 design (points 4, 5, 6, 7 and 11 of the owner's 16 December review), with "bars on the
chart" meaning the visible range (owner's answer). TypeScript/React only.

## Findings

- "Latest pattern only" took a pattern from the last 30 bars if there was one, otherwise the
  most recent of any age; with "Confirmed only" it hid the live (developing) setups, so a
  Breakout-Retest from October was shown as "recognized" in December.
- The toolbar scanned every endpoint of the whole history (native `lookbackBars: null`,
  `evaluateHistory: true`), so a 232-bar view could carry 125 episodes. The chart's own bars
  are not a smaller set: it shows a 512-bar preview, then loads the complete history.
- The Daily Scan cards use a latest-bar check on 800 bars with a quality floor of 75; the
  toolbar used full-history episodes with no floor, so the two disagreed.
- The Pattern Map drew every episode with labels, levels, targets and pivot dots.

## Change

- `src/features/chartPatterns/toolbarPreferences.ts`
  - New `viewMode` (`current` default, `latest-completed`, `history`) and `fullHistory`.
  - Defaults: Sensitivity **Conservative** (quality 75+, as the Daily Scan's "Best setups"),
    **pivot points off**. Storage key `...prefs.v2`; a saved v1 value is migrated once
    (choices kept, but Current setups, Conservative and pivots off) and then removed.
  - Helpers: `resolveVisibleStartDate`, `resolveToolbarChartPatternScanPlan`,
    `sliceBarsForToolbarScanPlan`, `toolbarPreferencesForViewMode` (Lifecycle and the old
    Study/Trading switch apply only to History), `selectToolbarChartPatternView`,
    `formatToolbarPatternAge`, `migrateLegacyToolbarChartPatternPreferences`.
- `src/features/chartPatterns/evaluation.ts`, `workerClient.ts`,
  `toolbarChartPatternService.ts`: `latestBarOnly` (latest-bar check, as the Daily Scan) and
  a `lookbackBars` window for the native backend; defaults unchanged (full history).
- `src/features/chartPatterns/toolbarChartPatternCache.ts`: optional `scope` in the cache
  key, so modes and windows never share cached results.
- `src/components/Toolbar.tsx`:
  - **Current setups**: last 800 bars, latest bar only, developing setups added; only live
    stages (developing, near breakout, breakout, confirmed, retest) are drawn.
  - **Latest completed**: the visible range; the single most recent pattern past its
    breakout, with "completed <date> (N bars ago)".
  - **History (study)**: the visible range plus 260 lead-in bars, or the whole history with
    **Full history**; every episode, the other episodes as faint outlines.
  - Messages: "No current chart pattern on this D chart (NSE:X, quality 75+)." and "No
    completed chart pattern in the visible range of NSE:X." instead of an old pattern.
  - Settings: one **Mode** select replaces "Study/Trading" and "Display"; **Full history**
    appears in History; **Lifecycle** is disabled outside History.
- `src/store/uiStore.ts`: `scannerPatternMap.outlineOnly`.
- `src/components/ChartCanvas.tsx` (owner-approved with the design):
  `buildScannerPatternMapGeometryDrawings` draws `outlineOnly` entries as thin dotted
  boundaries and necklines with no labels, levels, targets or pivot dots. The selected
  episode is still drawn in full by the overlay. The Scanner window's Pattern Map is
  unchanged (it does not set `outlineOnly`).

## Tests

- New `src/features/chartPatterns/__tests__/toolbarModesP1.test.ts`.
- Deliberate updates: `ToolbarChartPatternChipCHIP01.test.tsx` (added after PR #244's
  renderer CI failed 7 of its tests; same mock as below), `ToolbarAutoChartPatternsACP03.test.tsx` (mocks the stored preferences
  to History with no floor, the behaviour these auto/one-shot tests were written for) and
  `ScannerChartRouting.test.ts` (History with no floor; injects the new helpers into the
  handler harness).
- Checked by reading: `qualityScoringAndOverlapACP04`, `developingAndLifecycleACP05`
  (fixtures score 76-85, above the new Conservative floor), `recognizerControlsAndBreakdownsACP05C_09B`,
  `toolbarChartPatternUnificationACP02`, `toolbarChartPatternWorkerCHIP01`,
  `ScannerOverlayGeometry`.

## Intentionally not changed

Detection and scoring; the Daily Scan and Scanner cards; "Open Chart" from a card; the
toolbar's pattern selection (still its own list; P2 brings shared pattern sets); CP-1
one-shot and auto-recognize; the Scanner window's Pattern Map drawing; Rust.

## Risks to watch

- History's visible range follows the zoom at the moment of the scan; scrolling does not
  rescan.
- A stage computed on 800 bars in Current setups can differ from the same pattern's stage
  in History on a longer window.
- The stored `displayMode` and `recognizerMode` fields remain for old settings but no longer
  have controls.

## Backup

`backups\pre_opencode_changes_20261216_153151_p1_toolbar_modes_from_head` in the worktree:
the P1 files as they are at `main` (`1ac79d6`). The agent missed the backup before editing and
took these copies from git afterwards; the files were unmodified at that commit.
