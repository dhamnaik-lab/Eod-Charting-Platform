# Wave 5b: ask before closing while prices are being saved (4 December 2026, IST)

Branch `fix/wave5b-safe-window-close-20261204`, stacked on `fix/wave5a-atomic-price-writes-20261204` (`97b38c4`). Finding: AUD-H-03.

## Changes

- `src-tauri-shell/src/main.rs`: when the main window's close is requested while a price save is running, the close is prevented, the event `menu:closeBlockedBySave` is sent to the renderer and `shutdown` is logged. "A price save is running" means the shared price-store permit is held (Bhavcopy, Manual Import, quote changes, database deletion, Corporate Actions writes) or the Bhavcopy checkpoint lifecycle lock is held (startup recovery and the background checkpoint). New command `confirm_app_close(mode)`: `now` closes at once; `whenDone` waits on a background thread, checking every 500 ms, until neither lock is held, then closes. Both set a flag so the next close request exits through the existing shutdown path (native scan cancellation, numeric history shutdown, `app.exit(0)`).
- `database/price_store_operation_lock.rs`: `price_store_operation_in_progress()`. `bhavcopy/ingestion.rs`: `bhavcopy_checkpoint_in_progress()`. Both use `try_lock` and never block.
- Renderer (`src/components/CloseBlockedBySaveDialog.tsx`, `src/RootApp.tsx`, `src/store/uiStore.ts`, `src/features/app/menuCommandRouter.ts`, `src/platform/types.ts`, `src/platform/shell.ts`): `CloseBlockedBySaveDialog` ("Prices are being saved") with "Keep EOD Chart open", "Close when the save finishes" and "Close now"; `uiStore.closeBlockedBySaveDialogOpen`; the menu command router opens it; `DesktopShellApi.confirmAppClose` calls the new command through `src/platform/shell.ts`.

Closing with "Close now" is still recoverable: appends are journal-governed and, after Wave 5a, every other price write either completes its file swap or leaves the old file.

## Validation

| Check | Result |
|---|---|
| `rustfmt --edition 2021 --check` on the 4 changed Rust files | PASS |
| Shared Cargo `test price_store_operation_lock` | PASS, 5 passed (2 new) |
| Shared Cargo full `test` | PASS, 1,543 passed, 0 failed, 35 ignored |
| `npm.cmd run typecheck:renderer` | PASS |
| `npx.cmd vitest run --dir src` (full) | PASS, 299 files passed, 1 skipped; 2,295 tests passed, 1 skipped |

New tests: `wave5b_close_guard_sees_a_held_price_store_permit`, `wave5b_main_window_close_waits_for_price_saves`, and `src/components/__tests__/CloseBlockedBySaveWAVE5B.test.ts` (4 tests).

## Acceptance PASS (4 December 2026, about 11:21 IST, on the test `New Database`)

- With the rebuild of `e824469` (SHA-256 `6C24F198…2D46`), the owner clicked the main window's X during a repair re-download. The owner confirmed that the "Prices are being saved" window appeared. The app then closed while the session was still APPLYING, which matches "Close now" ("Close when the save finishes" would have let the session finish). The next download recovered the session (39,447 rows) and all files were whole (see the Wave 5a record).
- Not separately exercised on the desktop: "Keep EOD Chart open" and "Close when the save finishes"; both are covered by `CloseBlockedBySaveWAVE5B.test.ts` and the backend wait loop.
- A second owner test (11:31 IST, `New Database`, Date Range 2025-09-29..2025-09-30) showed the dialog again (screenshot). Its three choices rendered as unframed text, so they now use the framed dialog button style of `SheetTabs.tsx` (Keep open plain, Close when the save finishes accent, Close now red); typecheck PASS and the close-dialog Vitest file 4/4 PASS. Request Stop in that run finished the import already in progress (15,419 rows, 8,144 symbols, binary write 35 s with 7,247 rewrite-tail and 833 insert-historical files, about 4 ms per file) and reported "cancelled"; all 14,279 files were whole afterwards. Backup: `backups/pre_opencode_changes_20261204_113622_wave5b-close-dialog-buttons` (pre-edit copies of the two renderer files are in its `pre-edit-from-git` folder).
- Separate follow-up from the owner: closing only the Download Bhavcopy window does not stop a running download (a stop control or a close prompt there is later work).

Backups: `backups/pre_opencode_changes_20261204_024831_wave5b-safe-window-close` (12 files) and `backups/pre_opencode_changes_20261204_024935_wave5b-database-rs-from-git` (`database.rs`, copied from git `HEAD` because it was edited before its backup).
