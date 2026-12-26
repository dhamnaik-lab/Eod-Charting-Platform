# Four small fixes: closed tabs, old watchlist prices, the + button, a cancelled scan (UX-21 to UX-24) — 26 December 2026 IST

On the branch `claude/small-fixes-ux-21-24`, from `main @ 8ab69f1f`, in one draft pull request. Not merged and not built when this was written. The owner must rebuild the application to see it. Fix 2 changes Rust; the other three are TypeScript only.

## What changed

### UX-21: a closed tab can come back

- **Before:** closing a chart tab deleted its drawings, indicators and sheets, with no question and no undo.
- **Now:** the last 20 closed tabs are kept in memory. Each is kept in the form of a saved workspace: symbol, time frame, drawings, indicators and sheets, and no price bars. A restart empties the list.
- **What fills the list:** the x of a tab, a middle click, the x of a grid chart, Close tab, Close other tabs, Close tabs to the right, Reset tab to blank, and a loaded layout. A loaded layout replaces every open tab, so all of them are kept as one entry. A tab without a symbol is not kept.
- **A message** follows, for example "Closed NIFTY 5m", "Closed 3 tabs", "Reset NIFTY 5m to blank" or "The loaded layout replaced 4 tabs". Its **Undo** button brings back the tabs of that message.
- **Reopen closed tab** is in the right-click menu of a tab, in the menu beside +, in Ctrl+K, and on **Ctrl+Shift+T**. The shortcut does nothing while text is typed or a dialog is open, by the rule of Undo and Redo. With nothing to bring back, a message says so.
- **The tab returns at its old place** with its drawings, indicators, sheets and time frame. Its bars are read again. The ids of its drawings stay, so alerts on them stay linked.
- **Nothing open is replaced.** After Reset tab to blank or a loaded layout, the kept tabs come back beside the open ones.
- **One tab** comes back as the chart shown. **Several tabs** of one action come back together, and the chart shown stays.
- **Another database** empties the list.

Details:

- The limit of 20 counts tabs over all entries. The oldest entry goes first.
- When the old id of a tab is in use, for example after a loaded layout that holds that tab, the tab gets a new id.
- Closing a tab did not and does not tell the alerts that a drawing was deleted. The alert of a drawing on a closed tab stays as it was.
- The list of keyboard shortcuts names Ctrl+Shift+T.

### UX-22: an old watchlist price shows its date

- **Before:** a suspended or rarely traded symbol showed its last price and change as if they were of today.
- **Now:** when the last day of a row is older than the newest day stored for its exchange, the price is in the dimmed text color and a short date such as "12 Mar 26" stands in place of the change. The tooltip says "Last price is from 12 Mar 2026." Such a row has no sparkline and no change bar.
- **The newest day of each exchange** comes from Rust with `get_latest_closes`. It is the later of two sources, the same two that `list_recently_traded_symbols` uses: the binary state index and the price table. No symbol file is opened for it.
- **It is worked out once** for each state of the data. The window sends its count of data changes with the request, and Rust keeps the answer until the count or the database changes.
- **It does not hold up a chart** (corrected after review). The price table is not read as a whole: the last date of each listed symbol is looked up by its key. The lookup has its own read-only connection, so a chart that opens meanwhile does not wait for it. When it fails, the newest day is not known, and the prices of the rows still come.
- **A row that takes its closes from a loaded chart** takes the day of its last bar from that chart too (`peekCachedLastCloseDate`).
- **The later of the two sources is shown** (corrected after review). After an import, a chart in a hidden tab keeps its old bars until it is shown. Its row read "Last price is from ..." with the old day although a newer price was stored. Now the stored closes win when their day is later, and the price, the change, the sparkline and the day all come from that one source (`pickWatchlistCloses`).
- **A manual CSV import and its undo tell the index** (corrected on 27 December). In binary storage mode a manual import wrote the symbol files and not the index, so the newest day of the exchange stayed the old one, and no row was dimmed. The symbols that an import or its undo wrote are now recorded in the index again (`refresh_written_symbols`). When that fails the prices stay saved, and the log says so.
- **A Bhavcopy download does not have to wait for the index** (corrected on 27 December). The index gets the new day only when a background step ends, after the window has asked. The newest day is now also raised by the rows that were just read from the price files (`raised_by_rows`). When no row of the exchange on screen has the new day, the old rows are dimmed at the next change of the data.
- **When the newest day is not known**, the row is shown as before. This is so for an exchange with no stored daily files, such as one that has intraday data only.
- **A later day is not old.** A daily bar that a feed built today is later than the newest stored day, and is shown as before.
- The code works by date only. It has no exchange names and no "suspended" label.

### UX-23: the + button copies the chart shown

- **Before:** + opened an empty tab.
- **Now:** + opens a copy of the chart shown, with `duplicateChartTab`. A chart without a symbol has nothing to copy, so + opens a blank tab as before.
- **A small arrow beside +** opens a menu: Same Chart, Blank Chart, Reopen Closed Tab, Scanner, Backtester. Arrow down on the button opens it. Arrow keys, Home and End move in it, Enter chooses, and Esc closes it and returns to the button.
- **`createChartTab` is unchanged.** Layout presets, the Scanner, the Symbols panel, the menu command New Chart and Ctrl+K "New Chart Tab" still open a blank tab.
- **An intraday chart without intraday data** has a "Show daily chart" button beside Import data. Taken away again by [UX-26](2026-12-26_IST_TIME_FRAME_BY_SYMBOL_UX_26.md), which never leaves a chart on a time frame without data.

### UX-24: a scan cancelled during scoring says so

- **Before:** Cancel while the chart patterns were scored read as a finished scan.
- **Now:** the status says "Scan cancelled while scoring chart patterns; 12 matches kept without scores.", and the Daily Scan summary starts with "Daily Scan cancelled". The matches found so far stay.
- **Pattern stage alerts:** they are evaluated from the scored results. After such a cancel they were not evaluated, and they were still recorded as checked for the day. Now they are not recorded. Other alerts were evaluated by the scan itself, and stay recorded.

## Not changed

The saved workspace format, stored prices, what Undo and Redo do, `createChartTab`, the Alert scan, and alerts other than the record of checked pattern stage alerts above. No new packages. Several charts in one tab was not started.

## Files

- New: `src/features/charts/closedChartTabs.ts`, `src/features/app/useReopenClosedTabShortcut.ts`, `src/features/scanner/scanCancel.ts`.
- New tests: `src/features/charts/__tests__/closedChartTabsUX21.test.ts`, `src/features/app/__tests__/reopenClosedTabCommandUX21.test.ts`, `src/components/__tests__/newTabButtonUX23.test.tsx`, `src/features/scanner/__tests__/scanCancelUX24.test.ts`.
- Changed, UX-21: `src/features/charts/chartTabSessionController.ts`, `src/store/chartStore.ts`, `src/store/chartStoreTypes.ts`, `src/features/app/menuCommandRouter.ts`, `src/features/app/useChartHistoryShortcuts.ts`, `src/RootApp.tsx`, `src/components/CommandPalette.tsx`, `src/components/KeyboardShortcutsDialog.tsx`, `src/components/ChartTabs.tsx`.
- Changed, UX-22: `src-tauri-shell/src/database/eod_data/latest_closes.rs`, `src-tauri-shell/src/database/symbol_search.rs`, `src/types/desktop.ts`, `src/features/watchlists/watchlistCloses.ts`, `src/features/charts/chartInstrumentHydrationService.ts`, `src/store/chartStore.ts`, `src/store/chartStoreTypes.ts`, `src/components/Sidebar.tsx`.
- Changed, UX-23: `src/components/ChartTabs.tsx`, `src/components/FeedbackStates.tsx`, `src/components/ChartCanvas.tsx`.
- Changed, UX-24: `src/components/ScannerWindow.tsx`.
- Changed tests: `src/features/watchlists/__tests__/watchlistCloses.test.ts`, `src/components/__tests__/SidebarWatchlistC1.test.ts`, `src/features/charts/__tests__/instrumentCachePeekC1.test.ts`, and `src/features/scanner/__tests__/dailyScanDS1.test.ts` (one line: the call it looks for is now written over several lines).

## Checks

Run on the owner's PC on 26 December 2026, in the worktree of the branch, with the packages of the main folder.

| Check | Result |
| --- | --- |
| Renderer typecheck (`tsc -p tsconfig.json --noEmit`) | PASS |
| Whole renderer suite (`vitest run --exclude tmp/**`) | PASS: 514 files and 4,715 tests passed, 1 skipped |
| `rustfmt --edition 2021 --check` on `latest_closes.rs` and `symbol_search.rs` | PASS |
| Rust tests on the owner's PC | Not run; GitHub runs them, see below |
| In the application | Not run; needs a rebuild |

**Rust on GitHub:** the pull request runs the full Rust suite (`rust-cargo-ci.yml`). At `eef8f09a`, before the two corrections, it compiled on Linux, Windows and macOS, 2,082 tests passed, and the three `ux22` tests passed by name. A compile on the owner's PC is not needed for this.

**The corrections of 27 December** (the index after a manual import, and the newest day after a Bhavcopy download) were written in a cloud workspace too. `rustfmt --edition 2021 --check` on the four Rust files: PASS. The Rust tests run in the checks of the pull request. New tests: `ux22_written_symbols_are_recorded_again_and_an_unreadable_file_leaves_no_old_row`, `ux22_a_manual_import_and_its_undo_keep_the_last_dates_of_the_index_true` and `ux22_a_row_with_a_later_day_than_the_index_raises_the_newest_day`. Changed: `eod_binary_state.rs`, `latest_closes.rs`, `imports.rs`, `manual_import_recovery.rs`. To check in the application: import a CSV with one newer day for one symbol; the other watchlist rows of that exchange are dimmed and show their date. Undo the import: they look as before.

**The two corrections after review** were written in a cloud workspace. `rustfmt --edition 2021 --check` on the two Rust files: PASS. The typecheck, the renderer suite and the Rust tests of the corrections were not run there; the checks of the pull request run them.

Rust tests of UX-22: `ux22_the_newest_days_are_read_once_for_each_state_of_the_data`, `ux22_newest_days_that_cannot_be_read_are_not_known_and_are_tried_again` and `ux22_each_exchange_asked_for_gets_its_newest_day_once` in `latest_closes.rs`; `ux22_the_newest_day_of_an_exchange_is_the_later_of_the_index_and_the_price_table` and `ux22_the_newest_days_are_looked_up_without_reading_the_whole_price_table` in `symbol_search.rs`.

## Backups

In the worktree, `backups/`: `pre_opencode_changes_20261226_163829_ux21_24_small_fixes` and `pre_opencode_changes_20261226_165025_ux21_24_small_fixes_tests`. For the two corrections, in the cloud workspace: `pre_opencode_changes_20261226_174038_ux22_corrections`.

## Risks to watch

- **Memory:** a kept tab has no price bars. A test reads the kept list and finds none.
- **Watchlist speed:** a row reads one more text from memory and does one comparison of two dates. The newest days are worked out once for each change of the data, and not for each request. To be felt in the application on a list of 500 symbols.
- **Two tabs with the same id:** a tab that comes back while its id is in use gets a new one. Tested with a loaded layout.
- **The order of tabs after several reopens out of order:** each tab returns to the place it had when it was closed, so the order can differ from the first one.
- **A long date in a narrow sidebar:** when the date does not fit, only the dimmed price is shown, with the tooltip.

## To check in the application after a rebuild

1. Draw a line and add an indicator on a chart. Close the tab with the x. The message "Closed ..." appears; press Undo. The tab is back at its place with the line and the indicator.
2. Close a tab with a middle click, then press Ctrl+Shift+T. Type in the symbol search and press Ctrl+Shift+T: nothing happens.
3. Open four tabs, right-click one, choose Close other tabs, then Reopen closed tab. All come back in the old order.
4. Reset tab to blank, then Reopen closed tab: the old chart is back beside the blank tab.
5. Load a saved layout, then Reopen closed tab: the tabs from before are back beside those of the layout.
6. A tab with two sheets and a line with an alert: close it and bring it back. Both sheets are there, and the alert is still linked in Alerts.
7. Open another database: Reopen closed tab is greyed.
8. In a watchlist with a suspended or rarely traded symbol: its price is dimmed, a date stands in place of the change, and the tooltip names the day. Other rows are as before. Scroll a list of 500 symbols: it feels the same. Then open a watchlist symbol in a tab, select another tab, and import a newer day: the row shows the new price and no old date.
9. Press + on a chart with a symbol: a copy opens. Press + on a blank chart: a blank tab opens. Open the arrow menu with the mouse and with the keyboard, and close it with Esc.
10. Copy a chart on 5m of a symbol without intraday data: the notice has "Show daily chart", and it shows the daily chart.
11. Run a scan with chart patterns and press Cancel while it says "Scoring chart patterns". The status says cancelled, and the matches stay. The same in a Daily Scan: the summary starts with "Daily Scan cancelled".
