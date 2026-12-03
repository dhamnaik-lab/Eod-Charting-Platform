# IPC-01 chart activation: newest page first, then complete history

3 December 2026 IST · Renderer implementation and checks PASS · Windows desktop acceptance pending

Branch `feat/ipc01-chart-first-page-20261203`, based on `main@f25bb215fac43a93e427d93e783a6a5858d97f3c` (PR #155 merged at 11:21 IST). Owner-approved option B from the 3 December activation plan. Renderer only: no Rust, Cargo, database, build metadata or portable change.

## Behavior

- An interactive instrument load (`loadInstrument`) on a daily, time-based chart first requests the newest 512 bars as a V1 history page over the existing Base64 command, shows them, then requests complete history and replaces the page.
- Only complete history enters the shared instrument cache. Compare overlays, scanner, chart-pattern and workspace hydration reads are unchanged and still read complete history.
- The page is skipped, and the load works exactly as before, for weekly, monthly, quarterly and yearly charts; Renko and Heikin-Ashi; an instrument with drawings; a tab with compare overlays; complete history already cached; a force reload; a reload of the instrument already shown; and a requested span of 512 bars or more.
- The page never rebinds drawings, drawing scopes, compare overlays or manual price ranges, and it never claims a loaded price mode. The complete result goes through the existing `applyEodResultToTab`, keeps the page's right edge, and keeps any scroll made while it loads.
- A page error, or an API that returns no page metadata, is ignored and the complete load decides the outcome. If complete history fails after a page was shown, the page is cleared and the existing load failure and toast follow.
- When no page is requested the complete read starts in the same turn as before. When a page is requested and a newer instrument, database or price mode takes over while it loads, the complete read is not started, so another database's bars cannot be cached under this request's database key.
- Bounded Base64 was chosen over raw transport. In the 3 December trials raw saved 24.7% of bytes but its median invoke was not faster. [IPC-01 measurements](2026-11-29_IPC01_WINDOWS_CHART_HISTORY_CANDIDATE.md).

## Files

- `src/features/charts/chartInstrumentHydrationService.ts`: `CHART_HISTORY_PREVIEW_PAGE_SIZE`, `canShowHistoryPreview`, `applyHistoryPreviewToTab`, `clearHistoryPreviewFromTab`.
- `src/features/charts/chartInstrumentCompareController.ts`: optional `historyPreviewPageSize` dependency, page request and apply, viewport hand-over and failure clearing.
- `src/store/chartStore.ts`: passes the 512-bar page size to the controller.
- `src/features/charts/__tests__/chartHistoryPreview.test.ts`: 14 new tests.

The controller dependency is optional, so existing controller tests keep the single complete load.

## Checks

- **PASS** Owner-run `npm run typecheck:renderer`.
- **PASS** Owner-run `npx vitest run --dir src src/features/charts src/store src/platform`: 29 files and 192 tests passed, 1 file and 1 test skipped (the existing read-only parity acceptance test). The new file passed 14 tests; `chartRequestConsistency.test.ts` passed 28. No `tmp/` path appeared in the log.
- **PASS** `git diff --check`. All edited files keep CRLF line endings.
- **INCOMPLETE** Windows desktop acceptance on a rebuilt portable: first view and the switch to complete history, scrolling back past 512 bars, indicator values near the left edge, symbol link across tiles, several windows, and a symbol with drawings or compare overlays still loading in one step.

## Rollback

Revert the feature commit, or remove `historyPreviewPageSize` from `src/store/chartStore.ts` to restore the single complete load without other changes. Pre-edit backup `backups/pre_opencode_changes_20261203_113150_ipc01-chart-first-page`.
