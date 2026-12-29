# Live prices are saved once a minute again — 28 December 2026 IST

Found in the owner's live feed of Definedge and corrected on the owner's word "Fix it now".

## What was wrong

- The day files, and with them the open charts, stood at 15:20:19. The next save came at 15:58:03, almost 38 minutes later. In the quiet closing session the saves then came once a minute, as they should. The market time zone of the database had nothing to do with it: it was changed at 16:01, after the saves had come back. **No price was lost:** the live log had every one until the last at 15:42:26.
- A save went through the live log until nothing new was in it. A live feed always has something new, so one save followed the other without a pause. After such a run, the app waits ten times as long as the run took.
- Seen in the files: saves within 8 seconds of each other at 14:41, then pauses of many minutes. The arrival times of the day, played against the old rule, gave pauses of more than an hour.
- The fault is as old as the live feed (22 December). Replays did not show it, because they come to an end.

## What is different

One save takes what was there when it began, and each log file once. The next save comes a minute after it, or after ten times its length when that is longer. For the 10 symbols, with about 2 seconds for a save, that is about once a minute.

The last save after Disconnect is as before: it takes everything.

Changed: `src-tauri-shell/src/database/live_feed_session.rs` (`join_all`), and one new test in `live_feed_session_tests.rs`: a feed that never pauses.

## Checks

| Check | Result |
| --- | --- |
| `cargo check --tests` of the desktop shell | PASS |
| `rustfmt --edition 2021 --check` on both files | PASS |
| The new test and all others of the desktop shell | PASS on GitHub, Windows and Linux, in pull request #431 |
| In the application | **Not seen yet.** Build `20261228.161420` has the correction, and no price came after it was made. The next trading day shows it |

## Left

500 symbols take about 85 seconds for a save, by the estimate of the [plan](../plans/2026-12-28_IST_LIVE_PRICES_HOURS_STORAGE_CHARTS_PLAN.md), and the pause after it would be about 14 minutes. That is step 5 there, and not changed here.
