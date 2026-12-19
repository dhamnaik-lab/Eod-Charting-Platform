# IEOD-01 after the design review: the spike filter setting, chart notices and deleting a symbol's intraday data (19 December 2026 IST)

## Status

**Merged as PR #284 (`main @ d82d785`; all nine GitHub checks passed).** On 19 December 2026 IST the owner pulled, rebuilt and sent two screenshots of File > Intraday Settings: both new parts show, the stored data of BTCUSD reads one day of ticks, one month of 1-minute bars, a built daily file and a price step, and a rebuild reported "All 1 bar file was already in line." He wrote "done/ You can Proceed". He did not say whether he tried the delete or saw the strip on a chart. Built on branch `feat/intraday-review-gaps`, cut from `main @ f2f489e`, which holds phases I1-I8. Owner-approved: on 19 December 2026 IST, after checking a range chart of BTCUSD on Windows, he asked for the [design](../plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md) to be read again against the code, was given a list of what remains, and wrote "Build them" for its first three items and the stale status line.

Phase I8 is merged as PR #283 (`main @ f2f489e`; all nine GitHub checks passed). Its [record](2026-12-19_IEOD_I8_RANGE_BARS.md) and the tracking documents were written while that pull request was open; this change corrects them.

**Backup:** none. The owner chose a cloud branch and pull request instead of editing on his PC, so `main` changes only when he merges.

## What the review found

All eight phases of the design are on `main`. Read against the code, the design names four things that no part of the app did:

| # | The design says | Before this change | Here |
|---|---|---|---|
| 1 | D3 and §7: the spike filter's threshold is a database setting; "Changing it rebuilds the bars from ticks. Switching the filter off shows every tick in the bars." | The setting and the rebuild existed in Rust; no command and no screen reached them, so every database used 1% | Built |
| 2 | §9: a page says whether the spike filter left anything out, "so the chart can say so"; §4.7: a 1-minute bar file can be out of date with its ticks | The read carried both facts and the chart showed neither | Built |
| 3 | D4: ticks are kept "until the owner deletes them" | Nothing deleted a symbol's intraday data short of deleting the database | Built |
| 4 | §9: a trading day with more than 2,000,000 stored records cannot be read at tick, second or range time frames | Unchanged | **Not built here.** Built afterwards on the owner's word: such a day is read in parts ([record](2026-12-19_IEOD_BUSY_DAY_READ.md)) |

Two points are the owner's to decide and are unchanged here: whether "Filter weekends" should keep the hours after midnight of a Friday night session, and the design's line that the defaults D1-D11 are "still to be approved" (they are in use as written).

## What this changes

### For the user

**File > Intraday Settings** has two new parts under its own Save and Close. Each has its own buttons; the dialog's Save does not touch them.

- **Bad ticks (spike filter).** On or Off, and a threshold in percent with up to two decimals, from 0.01 to 100. "Stored now" shows what the database uses (1% until it is changed). **Save and rebuild bars** stores the setting and builds the 1-minute bars again from the stored trades, with the daily files built from intraday data; **Rebuild bars** builds them again with the setting as stored. The report says how many bar files were built again and how many trades were left out of their prices. Stored trades are never changed.
- **Stored intraday data of a symbol.** It opens on the symbol of the active chart. **Show what is stored** lists the days of ticks, the months of 1-minute bars, the daily file built from them and the price step. To delete, the symbol is typed again; only then does **Delete intraday data of <symbol>** work. It cannot be undone, and the screen says so.

**On an intraday chart** a small strip at the bottom left says:

- "Spike filter (1%): 13 trades are left out of the prices of the loaded bars." when the filter left trades out. Their sizes still count in volume, as before.
- "Some 1-minute bars of <symbol> are out of date with its ticks or the spike filter.", with a **Rebuild bars** button, when a month of 1-minute bars no longer matches its ticks or the stored filter.

The strip counts what is loaded, so it grows as older bars load. Its × hides it for that chart until the chart is opened again. A chart with nothing to say shows no strip.

### In the data

- One existing key gets its first writer from a screen: `intraday.spikeFilter.v1` (`off`, or basis points such as `100bp`). Its format is unchanged.
- Deleting a symbol removes its tick files, its 1-minute bar files, its built daily file under `intraday/daily_built/`, its rows in `intraday_partition_state` and its price step. **It never touches `eod_data/` or `eod_adjusted/`**: a symbol that also has imported daily data keeps it.
- No new table, key, file format or dependency.

## How it is built

- [intraday_maintenance.rs](../../src-tauri-shell/src/database/intraday_maintenance.rs) holds the five requests as plain functions over a folder and a connection: `get_intraday_spike_filter`, `save_intraday_spike_filter`, `rebuild_intraday_bars`, `read_intraday_stored_data`, `delete_intraday_data`. Each takes a versioned input that refuses unknown fields.
- Saving the filter writes the setting and then calls the existing rebuild (`refresh_intraday_bars_with_stored_settings`). When the price store is busy with another operation the setting stays stored and the result says the bars are still to be built; the next import or Rebuild bars builds them.
- Deleting takes the price store lock (a new operation kind, `IntradayDataDeletion`, in [price_store_operation_lock.rs](../../src-tauri-shell/src/database/price_store_operation_lock.rs)), so it cannot run beside an import or a rebuild. The backend refuses unless the symbol arrives typed a second time. It removes only files the app wrote, one by one, and removes a folder only when it is empty, so a file someone else put there stays. The table rows go last; a delete that stops halfway can be run again.
- The five commands are thin wrappers in [intraday_settings_command.rs](../../src-tauri-shell/src/database/intraday_settings_command.rs), registered in `main.rs`, and reach the renderer through `src/platform/*` only ([tauriDesktop.ts](../../src/platform/tauriDesktop.ts)).
- [intradayMaintenance.ts](../../src/features/intraday/intradayMaintenance.ts) holds the screen rules as pure functions: percent to basis points and back, the report lines, and the chart notes. [IntradayDataSections.tsx](../../src/components/IntradayDataSections.tsx) holds the two parts of the dialog; [IntradayChartNotes.tsx](../../src/components/IntradayChartNotes.tsx) the strip on the chart.
- The chart's notes are added up over the pages it has loaded in [chartIntradayBarsService.ts](../../src/features/charts/chartIntradayBarsService.ts) and kept with the tab's intraday state.

## For the owner to know

1. **Switching the filter off or changing it rebuilds every bar file of the database.** On a large database this takes a while and the dialog waits for it. There is no progress bar and no cancel on this screen yet.
2. **The count on the chart is of the loaded bars**, not of the whole symbol. At tick, second and range time frames the read counts trades exactly; at minute and hour time frames it counts from the stored 1-minute bars.
3. **Deleting cannot be undone.** The CSV files the data came from are not touched, so a symbol can be imported again.
4. **A deleted symbol with no daily data disappears from the symbol list**, because the built daily file that listed it is removed. A chart of it that is still open shows an empty chart after its next reload.
5. **One exchange name per delete.** A symbol stored under two exchange names is deleted under each on its own.

## Tests

- Rust, [intraday_maintenance_tests.rs](../../src-tauri-shell/src/database/intraday_maintenance_tests.rs), 9 tests on a hand-made fixture with two bad ticks: the default is 1% and not stored; switching off puts the bad ticks back in the bars and switching on takes them out, with the tick files byte for byte unchanged; an unreadable setting is refused; a rebuild brings out-of-date bars in line; the setting is stored while the price store is busy and a delete is refused then; stored data is counted from the files; a delete needs the symbol typed again; a delete removes one symbol and leaves the other symbol, the imported daily file and a foreign file alone; deleting the last symbol leaves no `intraday` folder and a new import works.
- Renderer, 28 new tests: [intradayMaintenance.test.ts](../../src/features/intraday/__tests__/intradayMaintenance.test.ts) (the rules), [intradayMaintenanceBridge.test.ts](../../src/platform/__tests__/intradayMaintenanceBridge.test.ts) (the five bridge methods send only contract fields), [intradayMaintenanceScreens.test.tsx](../../src/components/__tests__/intradayMaintenanceScreens.test.tsx) (the two parts and the strip), and one more in [IntradaySettingsDialog.test.tsx](../../src/components/__tests__/IntradaySettingsDialog.test.tsx).

## Checks (agent, cloud copy)

| Command | Result |
|---|---|
| `rustfmt --edition 2021 --check` on all 252 Rust files | PASS |
| `cargo test` on the intraday modules compiled outside the Tauri shell | PASS (206 passed, 5 ignored; 9 new) |
| `cargo clippy --all-targets -- -D warnings` on the same | PASS |
| `npm run typecheck:renderer` | PASS |
| `npm test` | PASS (3,166 passed, 1 skipped; 28 new) |
| `npm run build:renderer` | PASS |
| `git diff --check` | PASS |

The Tauri shell cannot be compiled in the cloud copy, so the five new command wrappers and their registration are first compiled by GitHub's workflows. Nothing was seen on screen: Windows portable acceptance is not claimed.

## Follow-up: the sideways scroll bar (19 December 2026 IST)

The owner's screenshots showed a sideways scroll bar at the bottom of File > Intraday Settings, with every visible part inside the window. The likely cause, inferred from the styles and not measured on screen: the two-column grids used plain `1fr` columns, which never become narrower than the field in them, so the two session columns with two time fields each grew past the dialog. The dialog has had those grids since phase I6. The fix, on branch `fix/intraday-settings-scroll`: every grid of the dialog and of its two new parts uses `minmax(0, 1fr)` columns, fields and inputs may shrink (`min-width: 0`), and the button rows of the new parts wrap. One new test in [IntradaySettingsDialog.test.tsx](../../src/components/__tests__/IntradaySettingsDialog.test.tsx) keeps a plain `1fr` column out of the dialog. Not seen on screen; the owner checks after his next rebuild.

## Owner steps

1. Review and merge the pull request.
2. Pull `main` and rebuild the portable build.
3. On Windows: open File > Intraday Settings. Switch the spike filter off with Save and rebuild bars, look at a 1-minute chart of BTCUSD, then set it back to 1%.
4. Open a BTCUSD intraday chart on a day where the filter leaves trades out and look for the strip at the bottom left.
5. Delete the intraday data of a test symbol, in a test database first, and check that its daily data, if it has any, is still there.
6. Say whether to take up the busy-day limit (item 4), and decide the two open points.
