# IPC-01 chart activation: newest page first, then complete history

3 December 2026 IST · Renderer, automated desktop and owner hand checks PASS · merged as PR #156 (`090a59c`)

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
- **PASS** Owner-built portable from this branch with `npm run tauri:portable:win` (release build 3m 00s), EXE SHA-256 `BFCDCD2E20BA36DACB857C669C1946DE289B88054E5B20837EE80C115C97046E`. The previous portable (`BFCDFCECE84D95A0F3B384978DC2148675DBE8A27637F6D66280C7A172413EBB`) was kept at `backups/portable_before_ipc01_first_page_20261203_120913`.
- **PASS** One-chart UI benchmark, `scripts/Measure-EOD-WindowsRenderer.mjs`, three fresh-process trials per app on the SHA-256-verified copy of the IPC-01 benchmark database. NIFTY click to latest quotation: median 86.9 ms (78.3, 86.9, 93.4) against 213.5 ms (213.9, 213.5, 209.3) on the previous portable, 59% faster. The new app sent the 512-bar page (44,207 bytes, 15.4 ms) and then complete history (647,290 bytes, 94.7 ms). RELIANCE has 264 bars in this database and loads in one request: 36.2 ms against 44.1 ms. Launch to controls: 1,404.6 ms against 1,704.3 ms; the old app ran second, so this gap is not attributed to the change.
- **PASS** Desktop check script driving the new portable through WebView2 DevTools on 127.0.0.1 with an isolated profile and the same copied database. NIFTY daily: 512-bar page then 7,580 bars, latest bar visible 60 ms and complete history arrived 144 ms after the click, the same 264 visible bars and an identical legend (date, OHLC and SMA(20)) before and after. Zoomed out it drew all 7,580 bars, and the left edge read 1996-05-20, older than the page start 2024-11-04. BANKNIFTY in weekly loaded in one complete request (5,308 bars). NIFTYNEXT50 back in daily used the page again (512 then 7,410). Returning to NIFTY made no request. Screenshots and `report.json` stay local under `tmp/ipc01-chart-first-page-20261203/app-check_122338/`; benchmark results under `tmp/fixtures/WINDOWS_IPC01_TIMING_20261203_IST/ui_new_121839/` and `ui_old_121928/`.
- **PASS** Owner hand checks on the rebuilt portable: with symbol link on, changing one of two tiles from NIFTY to BANKNIFTY changed both, each keeping its own zoom; a horizontal line drawn on BANKNIFTY stayed at the same price and dates after a full restart. Drawings stay per chart tab, as before. Compare overlays and several windows were not checked by hand; their rules are covered by unit tests. The hand checks also found that a restored Auto-Tile workspace loaded only the active tile; that older gap is fixed separately in [Auto-Tile startup](2026-12-03_1300_IST_AUTO_TILE_STARTUP_HYDRATION.md).

## Rollback

Revert the feature commit, or remove `historyPreviewPageSize` from `src/store/chartStore.ts` to restore the single complete load without other changes. Pre-edit backup `backups/pre_opencode_changes_20261203_113150_ipc01-chart-first-page`.
