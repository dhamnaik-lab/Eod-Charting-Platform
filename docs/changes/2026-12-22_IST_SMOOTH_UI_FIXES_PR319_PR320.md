# Smooth UI Phase 2 follow-up fixes (PR #319 and PR #320, 22 December 2026 IST)

## Scope

Renderer only: no Rust, IPC, schema, `.eod` or workspace-format change. The defects were found while reviewing Smooth UI Phase 2 (`8f28bee2`) and testing portable build `20261222.015734` on the actual database and profile.

- **PR #319** (code commit `55caf838`), merged to `main` as `998ab874`.
- **PR #320** (code commit `e674aae0`), merged to `main` as `7c72db6a`.

## Changes

| Defect | Cause | Fix |
| --- | --- | --- |
| The empty chart and Getting Started offered a Bhavcopy button that did nothing while the plugin was off | The actions were hard-coded in core | [FeedbackStates](../../src/components/FeedbackStates.tsx) `getChartEmptyStateActions` and [whatsNew](../../src/features/app/whatsNew.ts) `getOnboardingSteps` take the state from `usePluginActive('india-bhavcopy')`. With the plugin off, both offer Import data only |
| The "No data" message and its buttons could not be seen or clicked | No `z-index`, so the engine canvases (1 and 2) covered them | `z-index: 3` on an opaque `--chart-bg`. The loading placeholder shows only when there are no bars, and "No data" only after a load has finished ([ChartCanvas](../../src/components/ChartCanvas.tsx) `historyLoaded`) |
| Command palette and Symbol Search rows overlapped in long lists | Rows shrank to `--row-h` in a flex column | `flexShrink: 0` on the rows, with 6px vertical padding instead of 8px ([CommandPalette](../../src/components/CommandPalette.tsx)) |
| Closing a tab could leave the next chart blank | The close actions never loaded the chart they revealed | [chartTabSessionController](../../src/features/charts/chartTabSessionController.ts) `hydrateRevealedTabs`, used by Close, Close others and Close to the right, including tiled layouts |
| "Saved" appeared when a chart loaded | A data load replaces the drawings array | [DrawingToolStatusChip](../../src/components/DrawingToolStatusChip.tsx) skips the pulse when the displayed bars change with the drawings |
| Arrow keys got stuck while the mouse rested over the search list (PR #320) | Scrolling the list fired `mouseenter` on the row that moved under the mouse | Rows select on `mousemove`, and only when the pointer position has changed (`didPointerMove`) |

## Checks

- **PR #319:** `npm run typecheck:renderer`, then `npx vitest run src/components src/features src/store src/plugins` on `main @ b5eee479`: PASS, no failures (327 test files). Renderer CI PASS.
- **PR #320:** `npm run typecheck:renderer`, then `npx vitest run src/components src/features/app`: PASS, no failures. Renderer CI PASS.
- **Intentional test changes:** `FeedbackStatesB2` now expects plugin-aware actions, the opaque chart background and the `historyLoaded` condition. New cases are in `FeedbackStatesB2`, `whatsNewD3`, `DrawingToolStatusChipB3`, `CommandPaletteKeyboardNavigation` and `boundDCacheAndVisibleTabReload`.

## On-screen acceptance (actual database and profile)

| Portable build | `EOD Chart.exe` SHA-256 | Result |
| --- | --- | --- |
| `20261222.112418` (PR #319) | `3C672C8E331D5F310B7267565EF443D4A825412B4F0A2EEB161A581AD1AED48F` | PASS: empty chart and Getting Started with the plugin on, off and on again without a restart; palette rows; the revealed chart loads after closing a tab; no false "Saved", and "Saved" still shows after drawing |
| `20261222.122502` (PR #320) | `2849DC5B98614FA3B49C01FA1804777F8CA55CCAD5E54115FDA722BC58DC7074` | PASS: 12 Down presses move 12 rows in the command palette and Symbol Search with the mouse over the list; moving and clicking the mouse still select the right row |

Build `20261222.015734` was also used to recheck the five defects from the Phase A-D HOLD:

- **PASS:** watchlist symbol names stay visible (at normal display scaling), Esc on the tool dock, and the Compare search focus ring.
- **Not tested:** Getting Started completing on a first-run profile, and What's New opening by itself for an existing profile that has not seen it.

## Remaining

- The two untested HOLD items above, and the watchlist name check at 150% display scaling.
- Close others, Close to the right and tiled layouts are covered by automated tests only.
- The Bhavcopy check follows the plugin, not the database's market, so a non-India database still shows the button while the plugin is on.
- Watchlist sparklines read any cached bars for the symbol without checking adjusted or raw mode, so after a mode switch a symbol without an open tab can show the old mode's % change. Found by reading the code; not fixed.
- Watchlist drag-to-reorder is still not connected. **Correction to the Phase C and D entries:** `watchlist_items.sort_order` already exists and watchlists already load in that order, so option (a) needs a Rust command and the drag UI but no schema change.
