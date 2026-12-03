# Auto-Tile startup: load every visible tile

3 December 2026 IST · Renderer and Windows desktop checks PASS

Branch `fix/startup-tile-hydration-20261203`, based on `main@090a59c221064d13b223c276844e02a57f55b4ac` (PR #156 merged at 12:56 IST). Renderer only: no Rust, Cargo, database, build metadata or portable change.

## Problem

When a saved workspace in Auto-Tile was restored at startup, only the active chart was loaded. The other visible tiles showed "No chart data loaded" until each was clicked. Switching to Auto-Tile from the menu and loading a named layout already loaded the other tabs, so only the startup restore had the gap. The owner reproduced it on 3 December with two BANKNIFTY tiles. It predates IPC-01.

## Change

- `src/features/workspace/chartSnapshotHydrationService.ts`: after the active chart's existing startup load (unchanged: startup price mode, force reload, restored price-range check), a restored Auto-Tile workspace loads the other visible tiles one at a time, using `getVisibleTileTabs` (at most six). Each load uses the current price mode and the restored price-range check, and is skipped when the tab already has matching data, has no instrument, or the layout has changed to Single. A newer snapshot stops the remaining tile loads. Hidden tabs still load when selected.
- `src/features/charts/__tests__/chartRequestConsistency.test.ts`: four tests for the active-then-tiles order, Single layout unchanged, the six-tile limit, and a newer snapshot stopping the remaining loads.

## Checks

- **PASS** `npm run typecheck:renderer`.
- **PASS** `npx vitest run --dir src src/features/charts src/features/workspace src/store src/platform`: 32 files and 223 tests passed, 1 file and 1 test skipped (the existing read-only parity acceptance test). `chartRequestConsistency.test.ts` passed 32, including the 4 new tests. No `tmp/` path appeared in the log.
- **PASS** `git diff --check`. Edited files keep CRLF line endings.
- **PASS** Owner restart check on a portable rebuilt from `477fdad` with `npm run tauri:portable:win` (release build 3m 23s), EXE SHA-256 `C263773827CF59B66FA6F52E06823FA2973C68ECCA099F946536FB29D537A5FA`: a two-tile BANKNIFTY Auto-Tile workspace loaded both tiles without a click. The previous portable is kept at `backups/portable_before_startup_tiles_20261203_130657`. Each tile still keeps its own zoom and scroll; linking those is a separate next-phase item.

## Rollback

Revert the commit. Pre-edit backup `backups/pre_opencode_changes_20261203_125805_startup-tile-hydration`.
