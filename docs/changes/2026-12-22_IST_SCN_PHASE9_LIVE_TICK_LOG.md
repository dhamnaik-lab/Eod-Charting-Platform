# Scanner Phase 9: live tick log and replay feed — 22 December 2026 IST

Branch `claude/live-phase9-tick-log`, stacked on `claude/scanner-phase4-daily-bar`, draft pull request. Not merged. Source: phase 9 of the Scanner audit's roadmap and section 7 of the audit.

## What changed

- **A live tick log.** Each tick of a running feed is appended to a log in `<db>/intraday/live_log/` before anything else is done with it. A tick in the log survives a kill of the app. The disk is made to keep the log once a second, so a power cut can cost up to the last second.
- **The log joins the day files.** About once a minute, the log goes through the CSV import's own merge. The day files and the 1-minute bars are byte for byte the ones an import of the same rows writes, and the same trade is never stored twice. Late ticks go to their place, and the bars of their month are built again.
- **Its own rule beside imports.** Writing the log takes no price lock, so an import or a download that runs for minutes does not stop a feed. Only the join takes the lock. When the store is busy, the join waits and the log goes on growing.
- **A feed contract in the plugin SDK** (`live_feed.rs`). A feed states its symbols, time zone, time precision, size decimals, sequence numbers and heartbeat. It hands over ticks and reports lost connections and backfills. A helper turns running totals into trade sizes and tells of a total that falls. No field can hold a sign-in, so none can reach Core.
- **The replay feed**, the first feed: it plays one stored day of up to 50 symbols at 1×, 10× or full speed. It needs no broker and no network.
- **Feed status in File > Intraday Settings.** It shows Connected, Delayed, Stale, Replaying or Stopped, with the symbols, the last tick, how many ticks are safe in the log and how many are saved. It starts and stops a replay, and saves ticks that wait after the app was closed.

## Rules

- **Repeats.** With sequence numbers, a number counts once. Without them, equal ticks (time, price, size, side) of one delivery are separate trades, and a delivery that starts again after a reconnect adds only what is not stored yet. Two deliveries count as two CSV files do.
- **Full queue.** The queue between the feed and the log has a fixed size. When it is full, the feed waits. No tick is dropped.
- **Gaps.** A lost connection is kept in the new table `intraday_feed_gaps`, with its start and end for each symbol, until a backfill fills it. Bars inside can be asked for by `has_open_gap`. No screen shows it on a chart yet.
- **After a kill.** Ticks wait in the log. The next feed saves them, or the button "Save waiting ticks".
- **A damaged log.** The ticks before the damage are saved, and the file is kept as `.damaged`.

## What did not change

Nothing runs until the user presses Start replay, also not when the app starts. The import, its rules and its messages are the same; its code was only split so that the join can use it. No stored market file changes unless a feed runs. No dependency was added. No broker is connected, and no provider was chosen.

To turn it off: do not start a feed. Once no ticks wait, the `live_log` folder can be deleted.

## Known limits

- The replay is the only feed. A broker's feed needs its own plugin.
- No chart draws the ticks as they come. Open charts read again after each save, about once a minute. The live chart is phase 9b.
- Deleting a symbol's intraday data is refused while its ticks are in the log.
- A feed belongs to the database that was open when it was started. It goes on when another database is opened, and that database cannot be deleted while it runs.
- A join reads its log file from the start, up to 256 MB, and writes each changed day file whole. After a join, ten times its length passes before the next one.
- Without sequence numbers, a tick that comes more than 30 seconds late, just after a new log file was started, and that equals a stored tick in every field counts as a repeat.
- When the app is closed on a broker's feed, the time until the next start is not recorded as a gap yet. That comes with the first broker feed.

## Measured in the Linux cloud workspace

Release build, made-up ticks, ten ticks a call, one run each. These are not numbers of a Windows PC.

| Symbols | Ticks | Written to the log | One join of all of them |
|---|---|---|---|
| 50 | 500,000 | 1.7 million a second | 0.4 s |
| 500 | 1,000,000 | 2.8 million a second | 2.5 s |
| 2,000 | 1,000,000 | 2.0 million a second | 9.2 s |

The audit's largest target is 10,000 ticks a second for 2,000 symbols. The join was measured in an empty database, not with months of stored ticks.

## Checks run in the Linux cloud workspace

- `npm run typecheck:renderer`: PASS.
- Full `npm test` run, in two halves: PASS (3,594 tests, 1 skipped).
- `cargo test`: library 1,913 PASS, 1 FAIL; app binary 9 PASS. `resolves_standard_archive_paths` expects Windows path separators and cannot pass on Linux. This branch does not touch it.
- `cargo test -p eod-plugin-sdk`: PASS (6 tests).
- The 30 new library tests were run four more times in a row: PASS. One of them starts a replay in a process of its own and kills it: no logged tick was lost, and none was stored twice.
- `cargo fmt --check`: PASS.
- Not run: the Windows app, a portable build, the actual database, a real feed.

## Windows checks

Use a copy of the database.

1. Open File > Intraday Settings. Expect "Live feed: replay a stored day" at the bottom, with the status Stopped.
2. Replay the newest day of a symbol with ticks at full speed, saved under `REPLAY`. Expect the status to end at Stopped, and as many ticks saved as the day holds.
3. Open the same symbol under `REPLAY` on a 5-minute chart beside the original. Expect the same bars for that day.
4. Replay the same day again. Expect 0 new ticks.
5. Replay a day at 10×, and end the app in the Task Manager while it plays. Open the app again. Expect a line that ticks wait, and that "Save waiting ticks" saves them. Replay the day once more at full speed, and compare it with the original.
6. Start a CSV import of ticks while a 10× replay runs. Expect both to end well. If the import says that prices are being saved, try it again after a moment.
7. Delete the `REPLAY` symbol in the section "Stored intraday data of a symbol". Expect the original to stay.
