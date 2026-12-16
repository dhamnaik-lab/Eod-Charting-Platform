# CP-1: Toolbar Chart Patterns Click Is a One-Shot Scan Again (16 December 2026 IST)

## Status

**Committed on `main` as `5a1d1e1`** by the owner's chained command (typecheck plus the focused Vitest files below), which commits only when every step passes; the agent ran nothing. Awaits the owner's rebuild for an on-screen check. Owner-approved
("Yes, one-shot click") after reporting that the toolbar button auto-scans on every symbol
change.

## Finding

ACP-03 (`4251ce6`, 13 December 2026, `docs/changes/2026-12-13_ACP03_AUTO_CHART_PATTERNS_MODE.md`)
made every **Chart Patterns** click, and **Scan Now** in its settings, call
`setAutoChartPatternsEnabled(true)`. That setting is saved in `localStorage`, so after one click
every symbol, timeframe and Adjusted/Raw change rescanned (150 ms debounce) and there was no
one-time scan.

## Change

- `src/components/Toolbar.tsx`
  - A click or **Scan Now** scans the current chart once; it no longer turns on
    auto-recognize. Clicking again while patterns are drawn still removes them (and turns auto
    off if it was on).
  - Auto-recognize is switched only by the settings checkbox **Auto-recognize on symbol &
    timeframe changes**; its behaviour (debounce, LRU cache, silent rescans) is unchanged.
  - New `oneShotDrawingRef`: what a one-shot scan drew (overlay id, Pattern Map entries) and on
    which chart (tab, exchange, symbol, timeframe). When that chart changes and auto is off,
    only those drawings are cleared. An overlay or Pattern Map put there since, for example by
    the Scanner window's Open Chart, is left alone (compared by overlay id and entries
    identity).
  - Button tooltip when idle: "Scan chart patterns once on this D chart (auto-recognize is in
    the settings)".
- `src/store/uiStore.ts`: the saved setting key is now
  `eod-chart.auto-chart-patterns.enabled.v2`, so the value the old button saved (v1) is
  ignored and auto-recognize starts off. Ticking the checkbox saves v2.

## Tests

- `src/components/__tests__/ToolbarAutoChartPatternsACP03.test.tsx` (deliberate updates): the
  three auto-mode tests now turn auto on as the checkbox does (`autoChartPatternsEnabled =
  true`) instead of clicking, and the first one expects no toast (the initial auto scan is
  silent). New: a click scans once without enabling auto, a symbol change does not rescan and
  clears the click's overlay; an overlay replaced by something else is not cleared.
- `src/store/__tests__/uiStore.test.ts`: v2 key; new test that a v1 value is ignored.
- `src/components/__tests__/ScannerChartRouting.test.ts`: injects `oneShotDrawingRef` into
  the source-function harness (the handler now records its drawings).

## Intentionally not changed

The Scanner window, Pattern Map, ACP-03 cache and debounce, the settings modal layout, chart
pattern detection and drawing, Rust.

## Risks to watch

- Anyone who relied on auto mode must tick the checkbox once (the old saved value is ignored).
- An Adjusted/Raw switch on the same symbol and timeframe does not clear one-shot drawings
  (unchanged; the overlay records its price basis).

## Backup

`backups\pre_opencode_changes_20261216_121528_cp1_chart_patterns_one_shot` in the worktree.

## Validation (owner, PowerShell 7, from the worktree)

```powershell
Set-Location "E:\TA Projects\EOD Charting Platform\.claude\worktrees\scanner-slice-a-layout-46b439" && npm.cmd run typecheck:renderer && npx.cmd vitest run src/components/__tests__/ToolbarAutoChartPatternsACP03.test.tsx src/store/__tests__/uiStore.test.ts src/components/__tests__/ScannerChartRouting.test.ts && git add src/components/Toolbar.tsx src/store/uiStore.ts src/components/__tests__/ToolbarAutoChartPatternsACP03.test.tsx src/store/__tests__/uiStore.test.ts src/components/__tests__/ScannerChartRouting.test.ts docs/changes/2026-12-16_CP1_TOOLBAR_CHART_PATTERNS_ONE_SHOT.md && git commit -m "fix(toolbar): CP-1 Chart Patterns click is a one-shot scan; auto-recognize only from settings" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
