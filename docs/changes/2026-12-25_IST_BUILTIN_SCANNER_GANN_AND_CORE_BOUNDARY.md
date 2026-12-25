# Scanner and Gann are built in, and the core no longer needs an India plugin — 25 December 2026 IST

Step 1 of the [Broker design](../plans/2026-12-25_IST_BROKER_SECTION_DESIGN.md), approved by the owner on 25 December 2026. On the branch `claude/review-discussion-3b46c7`, from `main @ 93a2748d`, in [PR #368](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/368), merged on `main @ 4b8f79e2`, 25 December 2026. Tested in the application, build `20261225.140106`: all five checks pass (see the results below). TypeScript, one GitHub workflow and one Rust file. There is no broker code yet.

## What changed

**Scanner and Gann Price-Time.** Both were built in on screen already, but the code still registered them as plugins. Now it does not. The registered plugins are DNN Trend, India Bhavcopy and India Corporate Actions.

- The Scanner is always on, as before.
- Gann has its switch in **Settings > General**, as before, and is off until the user switches it on. A choice that was saved earlier stays, because it is kept in the same place.
- No outside package can take the ids `core-eod-scanner` and `gann-price-time`.
- Seen by the user: after a click on the Gann switch, the text says "Gann overlay setting changed" instead of "Plugin setting changed".
- `requiresCoreScannerPlugin` is removed. Only its own test used it.

**Watchlists from an exchange.** The watchlist code of the core imported types and the import service from the Bhavcopy plugin. Now the core has a small service of its own, `watchlistImportService.ts`. The Bhavcopy plugin registers itself there while it runs. Importing and updating work as before. When the plugin is off, the buttons are grey as before.

**GitHub check.** The job "Cargo check and native scanner tests" also compiles the app without the India plugins (`--no-default-features --features custom-protocol`). Until now, nothing checked that by itself.

## Why Gann has a default of its own

`isPluginEnabled` answers "on" for an id that is not registered. Without its own default, Gann would have appeared on the charts of everyone who never used the switch. `isGannPriceTimeEnabled` is on only when the user switched it on.

## Files

- New: `src/features/watchlists/watchlistImportService.ts` and its test
- `src/plugins/registry.ts`, `src/plugins/scanner/scannerPlugin.ts`, `src/plugins/analysis/gannPriceTime/gannPlugin.ts`
- `src/components/SettingsDialog.tsx`, `src/components/ChartCanvas.tsx`, `src/features/scanner/catalog.ts`
- `src/features/watchlists/watchlistOrchestrationService.ts` and `watchlistStoreController.ts`, `src/store/chartStore.ts` and `chartStoreTypes.ts`
- `src/plugins/india-bhavcopy/plugin.ts` and `watchlists/officialWatchlistImportService.ts`
- `.github/workflows/rust-cargo-ci.yml`
- `src-tauri-shell/src/database/eod_data/read_time_mapping.rs`
- Six test files

Backups, in this worktree's `backups`: `pre_opencode_changes_20261225_112856_broker_step1_builtins`, `pre_opencode_changes_20261225_113100_broker_step1_added_scope`, `pre_opencode_changes_20261225_113246_broker_step1_file_inventory` and `pre_opencode_changes_20261225_114425_broker_step1_lean_repair`.

## Checks

- Typecheck of the renderer: PASS. The first two runs stopped because the PC was out of memory. The same check on one thread passed.
- Whole renderer test suite: 4,270 tests pass, 1 skipped.
- The app without the India plugins compiles, tests included, with no warning: PASS, after the repair below.
- `rustfmt --check` on the changed Rust file: PASS.
- Rust tests and the compile of the normal version: PASS on GitHub, for the commit `ee18a278` of PR #368. 1,965 tests passed and none failed, among them 44 of the price reader and 25 of the adjusted store. The new check without the India plugins passed there too. On the PC, the test program could not be built, because the compiler ran out of memory twice.

New tests cover the default and the saved choice of Gann, the reserved ids, the list of plugins, the watchlist service with a plugin that starts, stops and fails, and that no file outside `src/plugins` imports an India plugin.

## Found and repaired: the version without India plugins was broken

The new GitHub check was tried here first, and it failed. This was older than this work: the last recorded check was on 20 December 2026, and since CA-02C ([PR #312](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/312), 22 December) the price reader of the core used rules of the Corporate Actions plugin.

The repair is in one file, `src-tauri-shell/src/database/eod_data/read_time_mapping.rs`, on the owner's word. Without the plugin, the reader uses no reviewed date mapping, so the check that stops on conflicting prices stays in force. With the plugin, the code that reads the mapping is the same as before; it only got a condition in front of it.

## Windows checks

After a rebuild:

1. **Settings > Plugins** shows DNN Trend, India Bhavcopy and India Corporate Actions, and neither the Scanner nor Gann.
2. **Settings > General**: the Gann switch is as it was before. Switch it on and save. Expect the overlay on the chart. Switch it off and save. Expect it to be gone.
3. The Scanner opens from the toolbar and a scan gives results.
4. Select an imported watchlist and choose **Update**. Expect the message with the numbers of added and removed symbols.
5. Switch India Bhavcopy off and save. Expect **Update** to be grey. Switch it on again.

## Results in the application, 25 December 2026

Portable build `20261225.140106` (`EOD Chart.exe` SHA-256 `420ED33BF0660C30FCC70F8967C2F8823A8BD66FD70EE3196840481013357D31`), built by the owner. Tested by Claude on the actual profile and `EOD DATABASE`, as the owner asked. The mouse was driven over the debugging port of the app. Only the watchlist was picked by a script, because the open list cannot be clicked that way.

1. **PASS.** Settings > Plugins lists DNN Trend, India Bhavcopy and India Corporate Actions.
2. **PASS.** Gann was off, as saved before. On and saved: the overlay was on the INFY chart. Off and saved: it was gone.
3. **PASS.** The Scanner opened from the Chart menu. The saved setup, Breakouts on NIFTY 500, gave 369 matches from 500 symbols with the native scan.
4. **PASS.** Update of NIFTY 50: 0 added, 0 removed, 50 unchanged, 0 unresolved.
5. **PASS.** With India Bhavcopy off, Update was grey and "Download Bhavcopy" was gone from the File menu. Both came back with the plugin.

**What the test left behind.** Both switches are as they were. The members of all watchlists are the same; NIFTY 50 has a new time of its last update. The scan also checked the owner's saved alert rules, as every such scan does, and added 5 entries to the alert history: the rule "Near Breakout -> Breakout" for ACUTAAS, CYIENT, FORCEMOT, GLENMARK and LTTS.

**Found, older than this work, not changed:**

- When Settings was opened from the menu on one page, a change on another page jumps back to the first page. Example: open Settings > Plugins..., choose General, click the Gann switch. The change is kept, but the page Plugins is shown again. For the same reason, the text about the change is replaced at once by "Opened General settings." The cause is an effect in `SettingsDialog.tsx` that runs again on every change of a setting.
- Settings > General says that the Scanner is available from the toolbar. It is in the Chart menu; no such button was seen on the toolbar.

## Recovery

Revert the commit. No stored data and no setting has a new form.
