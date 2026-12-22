# Sidebar default width and watchlist clipping (PR #322, 22 December 2026 IST)

## Scope

Renderer only: no Rust, IPC, schema, settings or workspace-format change. Code commit `af8bc531`, merged to `main` as `68113195`. The problem was found during the [Phase A-D HOLD recheck](2026-12-22_IST_SMOOTH_UI_FIXES_PR319_PR320.md).

## Cause

A sidebar that had never been resized has no stored width. `Number(null)` is 0, which was clamped to the 200px minimum, so the intended 228px default was never used. At 200px the watchlist sparkline and % change were cut off, the "Symbol N items" header wrapped over three lines, and Symbols panel names were cut to a few letters. 228px would still have been too narrow for the sparkline and %. The cause was the width, not the 150% scaling where it was first noticed.

## Changes

- **[workspaceStore](../../src/store/workspaceStore.ts):** `DEFAULT_SIDEBAR_WIDTH = 280`, used when the stored width is missing, blank or not a number. Stored widths are kept, and the 200-320px limits are unchanged.
- **[watchlistRowVisuals](../../src/features/watchlists/watchlistRowVisuals.ts):** `getWatchlistTrailingMode` shows the sparkline, bar and % from 270px, only the % from 240px, and neither below that. A % is never half cut off and misread.
- **[Sidebar](../../src/components/Sidebar.tsx):** uses that mode, and the row-density buttons wrap to a second line in a narrow sidebar.

## Checks

- `npm run typecheck:renderer`, then `npx vitest run src/components src/features/app src/features/watchlists src/store`: PASS, no failures. Renderer CI PASS.
- New cases are in `workspaceSidebarPanel`, `watchlistRowVisuals` and `SidebarWatchlistC1`.

## On-screen acceptance: PASS

Portable build `20261222.130637`, `EOD Chart.exe` SHA-256 `8594EB0575D13586D2041A19B1859BEEB66E07DF614CAC3F620A8610952AB50F`, on the actual database and profile. The never-resized, narrowed and 150% checks used temporary browser storage. The 150% runs used the WebView2 argument `--force-device-scale-factor=1.5`, not the Windows display setting.

| Check | Result |
| --- | --- |
| Never-resized sidebar, at 150% and at normal size | PASS: full names in the Symbols panel; name, sparkline, bar and % in the watchlist |
| Narrowed to about 255px (at 150%) | PASS: only the full % remains beside the name and exchange |
| Narrowed to about 225px (at 150%) | PASS: only the name and exchange |
| The owner's own stored width | PASS: kept |

## Notes

- A sidebar that was never resized now leaves the chart 80px narrower than before.
- At normal size, the header's density buttons sit on a second line at the default width. At 150% they fit on one line.
- In a very narrow sidebar, long names in the Symbols panel still shorten.
- Not fixed, and not caused by this change: starting a drag just beside the sidebar's edge selects toolbar text.
