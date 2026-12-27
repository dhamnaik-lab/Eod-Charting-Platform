# A broker as live feed — 26 December 2026 IST

Step 4 of the [Broker design](../plans/2026-12-25_IST_BROKER_SECTION_DESIGN.md), on the owner's word. Written on the branch `claude/broker-step4-live-feed-7f9484`, from `main @ 4ede7e40`, in [PR #396](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/396), merged on `main @ 18a73ea9`, 26 December 2026.

**Tested with the sample broker and with made-up data only.** Not tested in the application. No real broker is connected: real brokers are step 5, each with a plugin of its own.

## What you see

On a broker's card in **Settings > Brokers**:

- **Use for live prices.** One broker has it. Choosing another takes it from the first, and disconnects it.
- **Symbols.** You pick one watchlist. Beside it stands, for example, "412 of 500 allowed". The limit is known once the broker's program has run, for example after a login.
- **Connect** and **Disconnect.**
- **Status**, in plain words: connected and the time of the last price, stale, the next try after a lost connection, no volume, a gap, prices left out, and the symbols the broker does not know, with their list.

```text
  Sample broker (made-up prices)  1.2.0            Enabled   [x]
     Login          Saved on this PC…              [ Log in… ] [ Log out ] [ Forget login… ]
     Live prices    [x] Use for live prices
     Symbols        [ My Scanner v ]  412 of 2,001 allowed
     Status         Connected · last price 11:42:07
                    Prices for 404 symbols.
                    8 symbols are not known to this broker and get no prices.
     Trading API    [ ] Not available in this version
     [ Connect ]  [ Disconnect ]  [ Remove… ]
```

## How it behaves

- **Nothing connects by itself.** Prices start when you press **Connect**, also after a restart of the app.
- **Connect** starts the broker's program with the saved login and keeps it running. A broker without a usable saved login is not connected: the app asks you to choose **Log in…** first.
- **One feed at a time.** A broker cannot connect while a replay runs, and a replay cannot start while a broker is connected. **Stop** in **Settings > Intraday** also ends a broker's feed.
- **The program and the feed end** with **Disconnect**, the broker's switch, the **Brokers** switch, **Forget login…**, **Remove…**, and the app. The ticks are saved then. What cannot be saved before the app closes waits in the live tick log, as with a replay.
- **Log in…** and **Log out** wait until you disconnect.
- **Symbols.** The broker is asked for the app's own exchange and symbol. Only an answer for that very symbol counts. Symbols the broker does not know get no prices and are listed. A watchlist with more symbols than the broker allows is not connected, and the app says both numbers.
- **Prices** go the way of a replay: first into the live tick log, then into the day files and the 1-minute bars, and the live scan reads them. They are stored under the same names as the daily prices, only in the intraday store. A broker writes nothing to `eod_data` or `eod_adjusted`.
- **Time.** Each tick has the exchange's own time, as the broker sent it.
- **A new key** that the broker sends while it is connected is saved, encrypted as before. No text of a login is in the status, an error, a log or a file.

### When something goes wrong

| Problem | What the app does |
| --- | --- |
| The program does not answer within 10 seconds | Ends it, and says so |
| The connection or the program ends | Records a gap, and tries again after 5, 15, 30 and 60 seconds |
| 5 failures within 10 minutes | Stops trying. The status says why, and you choose **Connect** |
| The login has ended, or the broker asks for a new one | Does not try again. You choose **Log in…**, then **Connect** |

The plugin never connects again by itself. A program that was ended is started anew, checked against its fingerprint and the switches first.

## Choices that were made here

The design did not say these. Each can be changed if the owner wants it otherwise.

1. **A price becomes a tick only when it says something new:** something traded since the price before, or the price moved. A broker sends a snapshot of each symbol about once a second. Storing each one would fill the disk with ticks that say nothing.
2. **The first total volume of a symbol gives a tick without volume**, also after a gap. What traded before is not known. So the volume of a gap is not put on the first minute after it, where it would look like a volume spike.
3. **The watchlist is remembered by its number and its name**, for each broker, in `live.json` in the app's broker folder. In another database the same number can be another list; then the app asks you to pick again.
4. **A broker that keeps nothing for the next login cannot be connected yet.** Its login ends with the login window.
5. **A program that runs but is silent is shown as Stale.** It is not ended and started again; choose **Disconnect** and **Connect**.
6. **A watchlist with a symbol name that cannot be a folder name is not connected.** The app names the symbol.

## Limits

- **The first and the last minute of a session, and the minutes around a gap, can be incomplete.** History for gaps is step 6.
- Broker prices are snapshots, not every trade. The high and low of a minute can differ a little from official bars.
- An index has no volume. With a broker that sends no volume, the rules for volume spike and VWAP cannot work, and the status says "No volume".
- Open charts still refresh about once a minute. Charts that move with each price are step 7.
- There is no order function, and the Trading API stays locked.

## Measurement with the sample broker

Asked for by the design before step 5. Release build, on the owner's PC, 26 December 2026. The sample broker sends one price for each symbol about once a second.

| Symbols | Connected in | Prices a second | Latest tick after its own time | Left out | Memory of the program | Memory of the app's side |
| --- | --- | --- | --- | --- | --- | --- |
| 500 | 0.05 s | 475 | at most 0.99 s | 0 | 4.1 MB | 8.0 MB |
| 2,000 | 0.06 s | 1,900 | at most 0.93 s | 0 | 4.4 MB | 8.9 MB |

- **The feed keeps up.** No price was left out or refused. The sample's times are whole seconds, so a tick can look up to a second old when it arrives.
- 475 and 1,900 instead of 500 and 2,000: the sample waits one second after each round, so a round takes a little more than a second.
- "The app's side" is the test program with the part that reads the broker. The app itself was not measured.
- The live tick log behind it was measured on 22 December 2026 at about 2 million ticks a second ([record](2026-12-22_IST_SCN_PHASE9_LIVE_TICK_LOG.md)).
- Not measured: a real broker, many trading hours in a row, and the app with charts open.

To measure again: `cargo test --release --test live how_many_prices -- --ignored --nocapture` in `broker-plugins/sample-broker`.

## Where it is

| Part | Where |
| --- | --- |
| A connected broker as a feed: ticks, gaps, new tries, status | new `crates/eod-broker-host/src/feed.rs` |
| The choice of broker and watchlist | new `crates/eod-broker-host/src/live.rs` |
| Hiding the values of a login in texts | new `crates/eod-broker-host/src/hidden.rs`, taken out of `desk.rs` |
| Connect, Disconnect, and the switches that end a feed | `crates/eod-broker-host/src/desk.rs` |
| Connect in the app: the watchlist's symbols, one feed at a time | new `src-tauri-shell/src/database/live_feed_broker.rs`; `live_feed_command.rs` |
| The other desktop commands | `src-tauri-shell/src/brokers.rs`, `main.rs` |
| The card and its texts | `src/features/brokers/BrokersPage.tsx`, `brokerTexts.ts` |
| The way between them | `src/platform/`, `src/types/desktop.ts` |

No library is new. The live feed itself, the tick log, the replay and the live scan are not changed; a replay and a broker now start through one shared function.

The sample broker is version 1.2.0. To try what happens when a broker's program dies, it ends at once when a file named `end-now.txt` is put into the folder it runs in.

## Checks

- The app's side (`crates/eod-broker-host`): 42 tests PASS, 13 of them new. The new ones play a broker's program: what becomes a tick, a broker without volume, a new day, unknown symbols, too many symbols, no saved login, a program that ends, a lost connection, five failures, a silent program, an ended login, a new key, and the stop.
- Sample broker: 14 tests PASS, 4 of them new, with the real program: a watchlist is connected and its prices arrive; a killed program gives a gap and a new connection; the switches end the connection; more symbols than allowed are refused. They also look for the typed PIN and the kept key in every file and in the status: they are in none.
- Typecheck: PASS. Renderer tests of the page and the bridge: 25 PASS, 7 of them new. Whole renderer suite: 4,389 tests pass, 1 skipped.
- `rustfmt --edition 2021 --check` on every changed Rust file: PASS.
- The app compiles with the India plugins and without them (`cargo check`): PASS. The compiler warns about one unused function in `event_date_identity.rs`; that file was not changed here.
- The tests of `src-tauri-shell` compile (`cargo check --lib --tests`): PASS.
- **Not run: the tests of `src-tauri-shell`.** Their test program is too large for the memory of this PC. Four are new, in `live_feed_broker_tests.rs`. The first: broker prices give the tick files and 1-minute bars of an import of the same ticks, and raw and adjusted daily files stay byte for byte the same. The second: a killed program gives a gap, and a tick sent again is stored once. The third: a restart loses no tick and stores none twice. The fourth: the symbols of a watchlist. GitHub runs them with a pull request. In the first run of [PR #396](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/396) the second, third and fourth passed, on Linux and Windows. The first failed because of the test itself: it gave `ABC` daily prices only in the database of the broker, not in the one of the import. A symbol with daily prices gets no daily bar built from its ticks, so the two differed in that one row; the tick files and the 1-minute bars were the same. The test now gives both databases the same daily prices.
- **Not run:** the application. The parts for Linux and macOS were not compiled here.
- `scripts/validate-change.ps1 -Profile docs`: FAIL, for an older reason. `HANDOFF.md` names a file under `tmp/` that exists only in the main folder, not in a worktree.

## Checks for the owner after a rebuild

Use a copy of the database. The sample broker is built: `release/broker-plugins/sample-broker` in this worktree (`eod-broker-sample.exe`, SHA-256 `04361D78B89CB56B930D92A447C50794B095E854C12CD0B2195CBA281A3AA975`). To build it again: `scripts/Build-EOD-BrokerPlugin.ps1 -Name sample-broker -Mode Run`.

The sample broker knows only the exchange `SAMPLE`, with the symbols `S0001` to `S2000` and `SAMPLEINDEX`. So a watchlist needs at least one such symbol: import a small CSV file as `S0001` of an exchange named `SAMPLE`, and put it on a new watchlist together with one NSE symbol. This way was not tried here.

1. With **Brokers** switched off, open a chart, the Scanner and a replay. Expect everything as before.
2. Add the sample broker, switch on **Brokers** and **Enabled**, and log in with any user name and a PIN other than `0000`. Expect "2,001" as the limit once a watchlist is picked.
3. Tick **Use for live prices**, pick the watchlist and choose **Connect**. Expect "Connected · last price …" within a few seconds, the NSE symbol in the list of symbols the broker does not know, and "No volume for 1 symbol" if `SAMPLEINDEX` is on the list.
4. Open **Settings > Intraday**. Expect the feed as running there too, and **Start replay** refused while it runs.
5. Start a live scan in the Scanner. Expect it to run on the broker's symbols.
6. End `eod-broker-sample.exe` in the Task Manager. Expect "Connection lost… The next try starts in 5 seconds", then "Connected" again, and a line about one gap.
7. Choose **Disconnect**. Expect no `eod-broker-sample.exe` in the Task Manager, and an intraday chart of `S0001` with 1-minute bars.
8. Connect again, then switch **Brokers** off. Expect the program to be gone. Switch it on again: expect that nothing connects by itself.
9. Connect, close the app and open it again. Expect no broker program, and "Not connected". If ticks waited, **Settings > Intraday** offers to save them.
10. While it is connected, change `broker.json` in the installed folder of the broker (`brokers\installed\sample` in the app's local data), and end the program in the Task Manager. Expect that it is not started again: the status says that its files have changed, and after five tries the app stops.
11. Look at a daily chart of an NSE symbol. Expect it unchanged.

## Risks

- The approval shows which program runs, not that it is safe. A connected program runs as long as you are connected.
- A broker that sends wrong prices for a right symbol cannot be noticed by the app.
- Ticks are kept until they are deleted. 500 symbols with a new price each second are up to about 11 million ticks a trading day.
- The four tests of the app's own side were not run on this PC.

Backup, in this worktree's `backups`: `pre_opencode_changes_20261226_010720_broker_step4_live_feed`. **Recovery:** revert the commit. No stored price data has a new form. The file `live.json` in the folder `brokers` of the app's local data can be deleted; it holds only the two choices.
