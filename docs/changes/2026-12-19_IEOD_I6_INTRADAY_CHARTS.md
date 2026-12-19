# IEOD-01 phase I6: intraday charts, the time frame menu and Intraday settings (19 December 2026 IST)

## Status

**In two parts. The first part is merged; the second part is open as a pull request and not merged.** Owner-approved: asked "Should I start phase I6, or not yet?", he answered "Start phase I6" on 19 December 2026 IST. His word covers phase I6 only. Phases I7 and I8 are not started and each waits for his word. Decisions D1-D11 of the [design](../plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md) stand as written.

- **Part 1, merged:** PR #280, `main @ 3dbcde7`. Symbols that hold only intraday data are listed and open, charts show intraday time frames, the time frame menu has groups, favourites and "Add custom interval", and the time axis shows the time of day. The owner merged it himself while it was still marked as a draft, at the head it had then; the second part had not reached it.
- **Part 2, open as a pull request:** branch `feat/intraday-i6-settings-and-separators`, cut from `main @ 3dbcde7`. The Intraday settings dialog and its store, the chart clock, the "bar time shows" choice, day and session separators, the first day of the week, and the reload of open daily charts after an intraday import. Until it is merged, `main` has no Intraday settings dialog, no separators and no chart clock, and the import dialog on `main` still says that charts are not built yet.

The intraday CSV import dialog is merged: PR #279, `main @ 3e2a41a`. Its [record](2026-12-19_IEOD_INTRADAY_IMPORT_DIALOG.md) was written while its pull request was open; this change corrects the tracking documents.

**Backup:** none. The owner chose a cloud branch and pull request instead of editing on his PC, so `main` changes only when he merges.

## What this adds

### Part 1 (merged, PR #280)

- **Symbols with intraday data only** are found by symbol search and open as charts. Their daily chart reads the daily file that phase I4 builds from the 1-minute bars.
- **Intraday time frames on a chart.** A chart reads its bars through the phase I5 read (`getIntradayHistory`), newest page first, and reads older pages as the chart is scrolled back. A chart holds at most 250,000 intraday bars. When a symbol has no data fine enough for the chosen time frame, the chart says so and names the finest time frame the symbol has.
- **The time frame menu** on the chart header, after TradingView's: the groups Ticks (`1t`, `10t`, `100t`, `1000t`), Seconds (`1s` to `45s`), Minutes (`1m` to `45m`), Hours (`1h` to `4h`) and Days (`D`, `W`, `M`, `Q`, `6M`, `Y`); a star on each entry makes it a favourite, and favourites show as buttons on the header; **Add custom interval** takes a count and a unit (ticks, seconds, minutes, hours, days, weeks, months); groups can be collapsed. Favourites, custom intervals and collapsed groups are kept on this PC under the key `eod-chart.chart-timeframes.v1`. The first time, the favourites are `D`, `W`, `M`, `Q`, `Y`, so the header looks as it did.
- **Time-of-day labels on the time axis** for intraday time frames, with the date where a new day starts, and the time in the crosshair and data readout.
- **What an intraday chart leaves out for now:** compare overlays, scanner and pattern marks and corporate-action marks are drawn on daily and longer time frames only. Drawings keep their place when the time frame changes, because they are anchored by time.

### Part 2 (open as a pull request)

- **File > Intraday Settings** in the native menu, **Intraday Settings...** in the command palette and **Intraday settings...** at the foot of the time frame menu open a new window, [IntradaySettingsDialog.tsx](../../src/components/IntradaySettingsDialog.tsx), after AmiBroker's Intraday settings dialog and the design's section 5:
  - **Filtering:** show 24 hours, the day session only, the night session only, or the day and night sessions only; and **Filter weekends**.
  - **Day session** and **Night session**, each a start and an end on the market's clock. `00:00` to `00:00` means not set. A night session may cross midnight.
  - **Daily bars use:** exchange time, local time, or the day and night session times.
  - **First day of week** (Monday by default).
  - **Market time zone:** an offset from UTC in 15-minute steps.
  - **Daily charts read:** the daily file when there is one, or always the bars built from intraday data.
  - **Bar time shows:** the start or the end of the bar.
  - **Chart clock:** this PC's time, the market's time, UTC or a typed offset.
- **The settings belong to the database.** One exchange name can carry its own copy (decision D8), chosen at the top of the dialog; the copy can be removed, and the exchange then follows the database's settings again. The chart clock is a setting of the app on this PC, not of the database.
- **No market is built in.** A new database shows 24 hours, no session set, and the market time zone that the first intraday import fixed (UTC before any import). The dialog names no exchange and no trading hours of its own.
- **Charts follow the settings.** Intraday bars are filtered and the day's bars are grouped by the settings of the symbol's exchange; the time on the axis and in the readout is on the chart clock; a bar shows its start or its end.
- **Day and session separators** on intraday charts: a solid line where a new day starts and a dashed line where a new session starts. They are thinned out when the chart is zoomed so far out that they would crowd it.
- **First day of week** regroups weekly charts. With Monday, weekly bars are exactly as before.
- **Open daily charts read their prices again** after an intraday import, and after a settings save that built or removed a built daily file. Before this, a daily chart of an intraday-only symbol kept its old bars until it was reopened.
- The import dialog's footer now says where imported data is shown, instead of "The charts that show it are not built yet."

**What does not change.** `D`, `W`, `M`, `Q` and `Y` charts of end-of-day symbols draw the same bars as before: the daily store, the daily history read and CA-01 are untouched, weekly bars keep their ISO weeks while the first day of week is Monday, and intraday code still never writes `eod_data/` or `eod_adjusted/`. Storage stays in UTC; the settings change what is read and shown, not what is stored. No dependency is added, and no table: the settings are rows in the existing `settings` table.

## How it is built

### Part 1 (merged)

**Rust**

- [intraday_symbols.rs](../../src-tauri-shell/src/database/intraday_symbols.rs): lists the symbols that have intraday files and no daily file, and reads what a symbol has stored (its coverage). `symbol_search.rs` adds those symbols to search results; `eod_data.rs` serves the built daily file of such a symbol through the unchanged daily history read.
- `intraday_history.rs` and `intraday_history_command.rs`: small additions for the chart's read; the phase I5 contract is unchanged.

**Renderer**

- [chartTimeFrameMenu.ts](../../src/features/charts/chartTimeFrameMenu.ts): the menu's rules as pure functions (groups, favourites, custom intervals, which time frames a symbol's data can show) and its preferences; [ChartTimeFrameMenu.tsx](../../src/components/ChartTimeFrameMenu.tsx) is the menu, opened from `ChartHeader.tsx`.
- [chartIntradayBarsService.ts](../../src/features/charts/chartIntradayBarsService.ts): reads intraday pages and keeps them on the chart tab under `exchange|symbol|timeframe`, apart from the daily bars, which stay as they were on every time frame.
- [IntradayTimeAxis.ts](../../src/engine/IntradayTimeAxis.ts): time-of-day tick labels; `chartTimeframeKind.ts` tells daily from intraday time frames for the engine.
- [intradayImportEvents.ts](../../src/features/intraday/intradayImportEvents.ts): tells the chart store that an intraday import finished.

### Part 2 (open as a pull request)

**Rust**

- [intraday_settings_store.rs](../../src-tauri-shell/src/database/intraday_settings_store.rs): the settings as JSON in the `settings` table, under `intraday.settings.v1` for the database and `intraday.settings.v1.exchange.<EXCHANGE>` for one exchange name (trimmed, upper case). Writing the database's settings also writes `intraday.marketTimeZone.v1`, the key the imports have used since phase I3. Inputs refuse an unknown field. `get_intraday_settings` returns the settings in force for the database or one exchange and where they come from; `save_intraday_settings` saves or removes a copy and then refreshes the built daily files, reporting how many were built and removed and, when a refresh could not run, why.
- [intraday_settings_command.rs](../../src-tauri-shell/src/database/intraday_settings_command.rs): the two thin Tauri commands. `runtime.rs` adds the PC's offset from UTC for a given moment.
- `intraday_history.rs`: the read applies filtering and sessions from the settings of the symbol's exchange, and a continuation made with other settings is refused, so a chart reads again from the newest page instead of mixing two settings.
- `intraday_bar_refresh.rs`, `intraday_daily_build.rs`, `intraday_bar_import.rs`, `intraday_tick_import.rs`: the built daily file follows "Daily bars use" and "Daily charts read"; with "always the bars built from intraday data" a built daily file is kept for a symbol that also has a daily file, and `eod_data.rs` then serves it.
- `database.rs` registers the modules; `main.rs` adds the menu item, its event `menu:openIntradaySettings` and the two commands.

**Renderer**

- Bridge: `getIntradaySettings` and `saveIntradaySettings` in `src/types/desktop.ts`, `src/platform/types.ts` and `src/platform/tauriDesktop.ts`.
- [intradaySettingsValues.ts](../../src/features/intraday/intradaySettingsValues.ts) and [intradaySettingsForm.ts](../../src/features/intraday/intradaySettingsForm.ts): the dialog's rules as pure functions: the choices, the checks, the request to save, and whether anything needs saving at all.
- [intradayViewSettings.ts](../../src/features/intraday/intradayViewSettings.ts): the settings the charts read, per database and per exchange, and the chart clock, kept on this PC under `eod-chart.intraday-chart-clock.v1`.
- [intradayChartView.ts](../../src/features/intraday/intradayChartView.ts): turns a stored bar time into the shown time (chart clock, start or end of bar) and marks the first bar of each day and session. A bar's own time stays the bar's start in UTC, so drawings do not move when the clock changes.
- [IntradaySeparators.ts](../../src/engine/IntradaySeparators.ts): where the separators go and how they are drawn; `ChartEngine.ts` draws them.
- `chartDataUtils.ts`: weekly grouping takes the first day of week; Monday keeps the ISO-week grouping it had.
- `chartRuntimeController.ts` and `chartStore.ts`: the reload that already ran when the database changed is now also run after an intraday import and after a settings save that changed built daily files. The reload itself is unchanged.
- `uiStore.ts`, `RootApp.tsx`, `menuCommandRouter.ts`, `CommandPalette.tsx`: the dialog's open state, lazy loading behind the same boundary as the other tools, and the two ways to open it.

## For the owner to know

1. **Part 1 was merged while its pull request was a draft.** It is complete as far as it goes. The settings dialog, the separators and the chart clock are in the second pull request.
2. **Saving unchanged settings on a new database writes nothing.** Otherwise the first save would fix the market time zone to UTC before the first import could set it.
3. **Changing the market time zone, the sessions or "Daily bars use" rebuilds the built daily files** of intraday-only symbols. The dialog reports how many were built and removed. Daily files in `eod_data/` are never rebuilt or changed.
4. **Open point, unchanged from phase I2:** "Filter weekends" hides the hours after midnight of a Friday night session. Say if those hours should stay.
5. **On time frames of several weeks,** the date labels in the empty space right of the last bar step one week a bar.
6. **Compare, scanner, pattern and corporate-action marks** are not drawn on intraday time frames yet.
7. **A chart holds at most 250,000 intraday bars.** Older bars are not read past that.

## Tests

**Part 1 (merged):** Rust tests in `intraday_symbols.rs` (7) and added tests for the history read; renderer tests for the menu's rules and the menu itself, the intraday bars on a chart tab, the time axis, the import event and the bridge.

**Part 2**

- Rust: `intraday_settings_store.rs` (10 tests): a database with nothing stored shows 24 hours on UTC; the time zone of the first import is the default market time zone; every setting comes back as stored; an exchange name can carry its own copy; settings that break a rule are not stored; the bridge's form is checked field by field; stored text changed by hand is refused; the dialog reads and saves through the contract; and settings are saved even when the daily files cannot be updated at that moment. One added test each in `intraday_history_tests.rs` (the settings of the symbol's exchange filter the read, another exchange's copy changes nothing, and a continuation made with the old settings is refused), `intraday_bar_import_tests.rs` (the stored settings decide the built daily file) and `eod_data.rs` (daily charts read the built file only when the settings say so).
- Renderer, 62 new tests: [intradaySettingsBridge.test.ts](../../src/platform/__tests__/intradaySettingsBridge.test.ts) (5), [intradaySettingsFormI6.test.ts](../../src/features/intraday/__tests__/intradaySettingsFormI6.test.ts) (12), [intradayViewSettingsI6.test.ts](../../src/features/intraday/__tests__/intradayViewSettingsI6.test.ts) (8), [intradayChartViewI6.test.ts](../../src/features/intraday/__tests__/intradayChartViewI6.test.ts) (11), [IntradaySeparatorsIEOD01I6.test.ts](../../src/engine/__tests__/IntradaySeparatorsIEOD01I6.test.ts) (8), [chartIntradaySettingsIEOD01I6.test.ts](../../src/features/charts/__tests__/chartIntradaySettingsIEOD01I6.test.ts) (10), [IntradaySettingsDialog.test.tsx](../../src/components/__tests__/IntradaySettingsDialog.test.tsx) (8) and one test for the reload in `boundDCacheAndVisibleTabReload.test.ts`. Among them: weekly bars from Monday equal the ISO weeks, the dialog as first shown names no market and sets no session, and the import dialog says where imported data is shown.
- `lazyToolBoundary.test.tsx`: the new tool is behind the visible boundary (14 boundaries).

The project's tests run without a browser, so the dialog's clicks and the drawn separators are not driven by a test: their decisions live in pure functions, which are tested, and the on-screen behaviour is the owner's Windows check.

## Checks (agent, cloud copy), part 2

- `rustfmt --edition 2021 --check` on every Rust file of the repository (249 files, as GitHub's gate does): PASS
- The settings store and the changed intraday modules compiled outside the app crate with warnings as errors, together with the real modules of phases I1-I5: PASS (181 tests passed, 0 failed, 5 run on request)
- `cargo clippy --all-targets` on the same build, warnings as errors: PASS
- `npm run typecheck:renderer`: PASS
- `npm test`: PASS (387 files passed, 1 skipped; 3,033 tests passed, 1 skipped)
- `npm run build:renderer`: PASS
- `git diff --check`: PASS
- `cargo check` and `cargo test` inside the app crate: **not run in the cloud copy**, which lacks the system libraries the Tauri shell needs to compile. So `intraday_settings_command.rs` and the lines added to `runtime.rs`, `eod_data.rs`, `database.rs` and `main.rs` were not compiled here. GitHub's "Rust Compile and Test CI" and "Rust Rustfmt CI" workflows compile and test everything inside the crate, on Linux and on Windows, for the pull request. Do not call them passed until GitHub shows it.
- **Windows portable acceptance: not claimed.** No portable build was made, and neither part was seen on screen. GitHub's checks are not a Windows on-screen acceptance.

## Owner steps

1. Review the second pull request and merge it when GitHub's checks pass.
2. Pull `main` and rebuild the portable build.
3. The design's check before the next phase: `D`, `W`, `M`, `Q` and `Y` charts unchanged on screen.
4. On Windows: open a symbol imported with File > Import Intraday CSV, choose an intraday time frame from the time frame menu, add a custom interval and a favourite, open File > Intraday Settings, set a session and the chart clock, and look at the separators.
5. Say when to start phase I7. It is not started.
