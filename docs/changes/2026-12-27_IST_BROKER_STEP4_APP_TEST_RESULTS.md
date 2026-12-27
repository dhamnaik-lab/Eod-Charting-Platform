# Broker step 4: test in the application — 27 December 2026 IST

The eleven checks of [a broker as live feed](2026-12-26_IST_BROKER_LIVE_FEED.md), on the owner's word. **All eleven pass.** With the sample broker and its made-up prices only: no real broker and no real price.

- **Application:** the portable app of the main folder, built on 27 December 2026 at 15:50, `EOD Chart.exe` SHA-256 `71F5129480F6C23AF9AC53A57F64CF9649B9F001D700F7F856D37D9DDF3CD395`. Nothing was built for this test.
- **Sample broker:** 1.2.0, `eod-broker-sample.exe` SHA-256 `04361D78B89CB56B930D92A447C50794B095E854C12CD0B2195CBA281A3AA975`.
- **Database:** a copy with a profile of its own. It has the lists of the owner's database, the price files of `RELIANCE`, `TCS` and `NIFTY`, and a small CSV import for an exchange `SAMPLE`. The watchlist had `S0001`, `S0002` and `SAMPLEINDEX` of `SAMPLE`, and `RELIANCE` of `NSE`.
- **How:** clicks and keys were sent to the app's own window by a script. A few steps called the app's commands directly: the CSV import and the watchlist, the Brokers switch in check 1, and Connect in checks 9 and 10.
- **The owner's files:** size and time of the files directly in `EOD DATABASE`, of all files in `Intraday Database Test` and of the installed brokers are the same before and after. One file of the owner's profile was written: the app adds its lines to `logs/app-runtime.log` in `Documents\EOD Chart Profile` also when it runs with a test profile. Nothing else there was changed, and the typed PIN and the kept key are not in it.

## Results

| # | Check | Seen | Result |
| --- | --- | --- | --- |
| 1 | Brokers off: chart, Scanner, replay | Daily chart, a daily scan of one symbol, and a replay of the stored day run | PASS |
| 2 | Add, switch on, log in | Name, publisher and fingerprint are shown before the approval. "Saved on this PC, encrypted". "4 of 2,001 allowed". The program ends after the login | PASS |
| 3 | Use for live prices, Connect | "Connected · last price …" after 0.7 seconds. `NSE:RELIANCE` is named as not known. "No volume for 1 symbol" | PASS |
| 4 | The feed elsewhere, and no replay beside it | The feed is shown in **Chart > Live Feed and Replay**, where it is now, and no more in Settings > Intraday. The replay's fields and **Start replay** are off | PASS |
| 5 | Live scan | On 1-minute bars, 3 of 3 symbols were scanned. On 5-minute bars the notes say that no bar is closed yet. No match came up, so a live match was not seen | PASS |
| 6 | End the program, twice | "Connection lost… The next try starts in 4 seconds", then "Connected" again after 5 to 6 seconds. The gap is counted | PASS |
| 7 | Disconnect | The program is gone after 0.4 seconds. All 423 ticks are saved. The chart of `S0001` shows 1-minute bars | PASS |
| 8 | Brokers off while connected, and on again | The program is gone after 0.4 seconds. Nothing connects by itself afterwards | PASS |
| 9 | Close the app while connected, open it again | No broker program, not connected, login and watchlist kept. **Save waiting ticks** was offered; all 39 were stored already, so none was lost | PASS |
| 10 | Change `broker.json` while connected, and end the program | It is not started again: "Its files have changed since you approved it". After 5 failures in about two minutes the app stops trying | PASS |
| 11 | A daily chart of NSE | Shown. The raw and adjusted price files of the three symbols are byte for byte those of the owner's database | PASS |

## Found

Points 1 to 3 are corrected in [PR #423](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/423), merged on `main @ 0b9ee7e3` ([change record](2026-12-27_IST_LIVE_FEED_TEXTS.md)). Point 4 is left as it is.

1. **The Live Feed and Replay window says "No broker is connected"** also while one is connected. The sentence is about replays.
2. **After a normal close while connected,** the next start says that a feed "was cut off before its last ticks were saved", although all were saved. It is harmless but worries.
3. **"1 symbol is not known to this broker and get no prices"** has a small grammar mistake.
4. For about a second after the program ended, the status says "Stale" before it says "Connection lost".

## Not tested

A real broker, a whole trading day, many symbols in the application, a live scan with a match, Linux and macOS.

Left for the owner's word: the copy and the pictures, about 480 MB, in `tmp/fixtures/broker-step4-app-test-20261227/` of the worktree `broker-dhamtahub-x-plugin-e81e3b`.
