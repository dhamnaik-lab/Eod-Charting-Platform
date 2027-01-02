# Core decoupling and market rules: Rust tests and test in the application — 2 January 2027 IST

Pull requests #496, #497, #498, #500, #501, #502, #503 and #504, tested together on `claude/decouple-5b-market-money @ d5a5081e`, which holds all eight.

**Result: nothing was found that these eight pull requests broke. No code was corrected.** One point of the test list does not work on a copy of the owner's database, and it does not work in the present app either (see "Found, and older than this work"). After the test `main @ 50e05043` was brought into all eight branches, because they conflicted with it in `HANDOFF.md` and the next-thread prompt. The code of both sides is unchanged by that, and the two sides change no file of the windows in common. The application was not built again, so these branches together with #505 and #506 are not tested in it.

## What was tested with what

| | Build | Made from | SHA-256 of `TickAnvil.exe` |
| --- | --- | --- | --- |
| OLD, the present app | `20270102.102224` | `main` with #505 and #506 | `D24D3DB0…4B6B4578` |
| NEW, the test build | `20270102.123453` | `d5a5081e` | `6AE85DF3…05720455` |

- Copies of `EOD DATABASE`, `Intraday Database Test` and the profile under `tmp/fixtures/decoupling-app-test/`: `OLD`, `NEW`, `OLD5` and `NEW5` (five missing dates), `INT` (interruption), `EMPTY` and `EMPTY-OLD` (new database). Each app had its own `EOD_CHART_PROFILE_DIR`, `EOD_CHART_PORTABLE_ROOT` and `WEBVIEW2_USER_DATA_FOLDER`.
- The apps were driven over a local WebView2 debugging port. Downloads, lists, scans and large backtests also ran through the same backend commands that the windows call. The file window of the import was answered by the test script.
- `price_storage_mode` is `binary`: the daily prices are in the `.eod` files. `eod_prices` holds two rows, and it was compared too.

## Rust tests on Windows

| Build | Result |
| --- | --- |
| Default, the 22 filters of the test list | PASS: 1,526 passed (1,522 in the library, 4 in the program), 0 failed, 34 ignored |
| Without the India plugins: `normalized_feed_writer`, `data_feed_host`, `bootstrap`, `database_hooks` | PASS: 24 passed, 0 failed, 1 ignored |

The filters `bar_batch` and `read_time_mapping` match no test name. The moved writer is tested under `bhavcopy::`, the mapped dates under `corporate_action_imports`. The first compile attempts ran out of memory on the PC; they passed after other programs were closed.

## The application

| Point | Result | What was seen |
| --- | --- | --- |
| 1. Both copies open twice | PASS | No message. Every table of both databases has the same number of rows as an untouched copy; 34,192 and 39 `.eod` files |
| 2. `idx_instruments_bse_security_code` | PASS | Once in the Indian copy, once in a new empty database |
| 3. Daily download of a missing date, 28 December 2026 | PASS | NSE 3,618, BSE 5,291, NSE_INDEX 138, BSE_INDEX 79 rows in both. All 34,209 price files have the same SHA-256, `instruments` and `eod_prices` are the same, `bhavcopy_recovery\sessions` is empty |
| 4. The same date again | PASS | 0 rows added, no price file changed |
| 5. Repair of 15 October 2026 | PASS | 49 BSE_INDEX bars replaced in both, all files the same. More: NSE and BSE of 18 November 2026 deleted and downloaded again, see below |
| 6. Interrupted write | PASS | Process ended while the journal was `APPLYING` and about 1,050 files were written. After the next download the sessions folder is empty and all 34,261 price files equal those of an uninterrupted OLD copy |
| 7. Time for five dates | PASS | OLD 62.5 and 60.5 s, NEW 50.7 and 65.7 s. Without the download itself, in the clean second round: OLD 49.9 s, NEW 48.7 s. Files the same, 44,775 rows |
| 8. Quote check, RELIANCE and TCS, October to December | PASS | No gap, with five holidays on weekdays in the range. A real gap of May 2025 is found by both apps |
| 9. Charts | PASS | JSWDULUX (split), TECHM (bonus), EVONILE (was NOVARTIND) and NIFTY, adjusted and not: eight pictures, the same pixel for pixel. 24 chart answers of eight symbols the same |
| 10. Approve and take back | PASS | Bonus of BSE:CHOICEIN: earlier prices halved, then as before. The same in OLD |
| 11. Official watchlists and source address | PASS | Nifty Auto and BSE Bankex updated. Address changed and changed back in the window; a write around the review is refused with the same code |
| 12. Import of NASDAQ:AAPL | PARTLY | The import and the chart work. The undo removes the prices. It removes the symbol in a new database, but not in the copy of the owner's database |
| 13. Import of a made-up NSE and BSE symbol | PARTLY | NSE gets EQ, BSE gets no series. The undo is as in point 12 |
| 14. Symbol lists, Market Movers, Scanner | PASS | The same numbers and the same results for NSE and BSE. The owner has no saved scan, so one was saved in OLD and opened in NEW: 209 matches in both |
| 15. Backtester | PASS | Two runs, a saved run, a comparison and a short run: every line of text the same, with ₹, lakh and crore. The short side is refused with the same text until the box is ticked. NSE_INDEX and NIFTY are filled in |
| 16. Default exchange | PASS | With BSE, Import and Backtester start with BSE. Set back to NSE |
| 17. Long Position and price labels | PASS | ₹ in label and settings, the same amounts as in OLD. Two decimals for a share and for NIFTY. A BANKNIFTY future of NFO shows IST and lakh, where OLD shows UTC and K |
| 18. New database with NASDAQ:AAPL | PASS | No ₹, no benchmark, and no NSE as the first choice without a default exchange |

**More than the list asked, for the moved writer:** in `OLD5` and `NEW5` all bars of 18 November 2026 were deleted in the app and downloaded again, so that bars had to be written in the middle of the files. 8,904 rows came back in both, and all 34,261 price files are the same.

## Found, and older than this work

Each of these is the same in the present app. Nothing was changed for them.

1. **The undo of an import keeps the empty symbol in a database with adjusted price files.** The import makes a row in `adjusted_eod_sync_state`, and `load_symbol_reference_set` in `manual_import_recovery.rs` counts that row as a use of the symbol. So the corrected undo of #501 has an effect only in a database without adjusted price files.
2. After an import or an undo, the symbol list on the left keeps its old content until another tab of it is chosen or the app starts again.
3. After the undo of the only import of an exchange, its empty folder under `eod_data` stays, and the exchange stays in the lists.
4. The BSE index file of one date comes from one of two official sources, with 79 or 144 rows, depending on which one answers. 1 January 2027 came with 144 rows in one run and with 79 rows in five others. In the run with 144 rows the interrupted copy differed from the others on that date of BSE_INDEX only, so point 6 was done a second time.
5. RELIANCE has no prices from 1 to 30 May 2025 on NSE.
6. The app writes its log to the real profile, `Documents\EOD Chart Profile\logs\app-runtime.log`, also when it runs with a test profile.

## The owner's files

SHA-256 of 83,034 files: `EOD DATABASE`, `Intraday Database Test`, `New Database`, `E:\Charting platform Intraday live data`, the profile, and the app's own folders in AppData.

- The owner used the present app from 12:01 to 12:03, after the first list. That session changed 30 files of the intraday database and the broker folder. So a second list was made at 12:05.
- Between the second list and the last one, one file differs: `logs\app-runtime.log` of the profile.
- That log grew by four lines in all, from two starts and stops of the **present app** on the copy. After the first start the file was held open for reading only while a test app ran. One of these holds did not work, which let two of the four lines through. It was corrected before the test build was started. The test build wrote nothing there.

## Left on the PC

- Test build: `release\tauri-portable-win\TickAnvil Portable decoupling test\`. The other portable folders are as before; `TickAnvil Portable` is still the test build of #495.
- Evidence: `tmp\fixtures\decoupling-app-test\evidence\`.
- Database copies, about 22.8 GB: `OLD`, `NEW`, `OLD5`, `NEW5`, `INT`, `EMPTY` and `EMPTY-OLD` in `tmp\fixtures\decoupling-app-test\`. They go on the owner's word.
