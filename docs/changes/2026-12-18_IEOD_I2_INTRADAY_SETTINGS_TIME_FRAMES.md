# IEOD-01 phase I2: intraday settings and the time frame model as pure functions (18 December 2026 IST)

## Status

**Merged on `main @ a3444f1` (PR #274, 18 December 2026 IST).** All nine GitHub checks passed on the pull request. Built on branch `feat/intraday-i2-settings-timeframes` (cut from `main @ f2f4123`, which holds phase I1, PR #273). Owner-approved ("Start phase I2"), 18 December 2026 IST. His word covers phase I2 only; phases I3-I8 each wait for his word. Decisions D1-D11 of the [design](../plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md) stand as written.

**Backup:** none. The owner chose a cloud branch and pull request instead of editing on his PC, so `main` stays untouched until he merges.

## What this phase adds

The rules of design sections 5 (intraday settings), 6.1 (time frame model) and 6.2 (how each time frame is built), written twice as pure functions and tested against one shared list of hand-checked cases:

- **Rust:** [intraday_time.rs](../../src-tauri-shell/src/database/intraday_time.rs), registered in [database.rs](../../src-tauri-shell/src/database.rs) with one line (`pub mod intraday_time;`). It uses the standard library and the date helpers of [intraday_format.rs](../../src-tauri-shell/src/database/intraday_format.rs); three of those helpers change from private to `pub(crate)` and nothing else in that file changes.
- **TypeScript:** [timeFrame.ts](../../src/features/intraday/timeFrame.ts), [intradaySettings.ts](../../src/features/intraday/intradaySettings.ts) and [intradayTime.ts](../../src/features/intraday/intradayTime.ts) under the new folder `src/features/intraday/`.
- **Shared cases:** [intraday_time_vectors.txt](../../src-tauri-shell/src/database/intraday_time_vectors.txt), 218 lines worked out by hand from the design. The Rust test and the renderer test both read this file, so the two sides cannot drift apart unnoticed. Both also hold the number of lines of each kind.

**No app behaviour changes.** Nothing calls the new code yet: no command, no store, no chart and no menu. Nothing is saved, no table is added and no dependency is added. Today's chart types still hold the five letters `D`, `W`, `M`, `Q` and `Y`, and none of the about 39 renderer files that name them is edited; phases I6 and I7 move them. No market is named outside test data: trading hours, the day start, the first day of the week and the market's offset from UTC are all values of the settings, and a new database starts with 24 hours and no session.

## What the functions do

| Function (Rust name; the TypeScript name is the same in camel case) | Result |
|---|---|
| `TimeFrame::parse`, `to_text` | Read and write `100t`, `30s`, `7m`, `2h`, `3D`, `2W`, `6M`, `10r`. The saved values `D`, `W`, `M`, `Q` and `Y` still load, as 1 of each |
| `TimeFrame::normalized`, `legacy_letter`, `source`, `fixed_seconds` | One form for equal time frames; today's letter; what the bars are built from (ticks, 1-minute bars or the daily file); the bar length for second, minute and hour time frames |
| `IntradaySettings::neutral`, `validate` | A new database's settings; whether a set of settings can be used |
| `parse_utc_offset`, `parse_session_minute` and their `format_` pairs | The market time zone as stored text (`+05:30`) and a session time as typed (`09:15`) |
| `is_visible` | Whether a chart shows a record at a time (Filtering and Filter weekends) |
| `trading_day` | The day a time belongs to, with its start, end and date ("Daily bars use") |
| `segment_bounds_us`, `intraday_bar_bounds_us` | The segment and the bar that hold a time, for second, minute and hour time frames |
| `bar_display_time_us`, `week_start_day_number`, `chart_clock_offset_minutes` | "Bar time shows", "First day of week" and the chart clock |

Times are UTC microseconds, as in the phase I1 files. The functions read no clock: the caller passes the PC's offset from UTC, which only "Daily bars use: local time" and the chart clock need.

## Rules this phase fixes

The design sets the model. Where it left a detail open, this phase fixes it as follows, the same on both sides:

1. **Counts.** The limits are those of design section 6.1. A quarter and a year take the count 1 only, as today's `Q` and `Y`; longer spans are written in months (`6M`).
2. **Text form.** Digits with no leading zero, then one unit letter, and nothing else. `1m` is a minute and `1M` is a month. A letter alone loads only for `D`, `W`, `M`, `Q` and `Y`.
3. **One form.** `3M` is `1Q`, `12M` is `1Y`, and whole hours of minutes are hours (`60m` is `1h`). Seconds stay seconds, because second bars are built from ticks and minute bars from 1-minute bars.
4. **Sessions.** A session's start is inside it and its end is not. `00:00` to `00:00` means not set. The night session may cross midnight; the day session may not, though it may end at `00:00`. The two sessions may touch but not overlap.
5. **Settings that need a session.** "Day session only" needs a day session, "night session only" a night session, and "day and night session only" both. "Daily bars use: day and night session times" needs both.
6. **Market time zone.** `-12:00` to `+14:00` in steps of 15 minutes.
7. **The day by session times.** It begins at the start of the night session, lasts 24 hours and carries the date on which its day session ends.
8. **Segments.** A day is cut at its start and at the start and end of each session that is set, whatever the Filtering choice: Filtering hides rows and does not move a boundary. Bars before, between and after the sessions are anchored the same way, at the cut before them.
9. **Midnight and the night session.** With "Daily bars use: exchange time" the day starts at midnight, so midnight cuts a night session that crosses it and no bar crosses midnight. With "day and night session times" the day starts with the night session, so the night session is one segment and a bar may cross midnight.
10. **Weekends.** "Filter weekends" hides Saturday and Sunday on the market's clock, session or not. The part of a Friday night session that falls after midnight is on Saturday and is hidden.

**For the owner to know:**

- Point 10 follows the design's wording. If the hours after midnight of a Friday night session should stay on screen, that is a change to decide before phase I6 builds the settings dialog.
- The renderer holds a time as a JavaScript number, which is exact only up to 2^53. The TypeScript functions therefore accept times up to 100,000 days either side of 1970 (about the years 1696 to 2243) and refuse anything else. The Rust side accepts the whole range of the file format.
- The PC's summer time is not modelled here. The caller passes the PC's offset in force for the time in question, which phase I6 reads from the operating system.

## Left for later phases

- Tick-count bars, and bars of several days, weeks or months counted from the first trading day of each calendar year: phase I5 (aggregation), which needs the data.
- Range bars: phase I8. The unit is in the model now (decision D10).
- Saving the settings, the override per exchange name (decision D8) and acting on "Daily charts read": not in this phase. The import of phase I3 sets the market time zone and the dialog of phase I6 edits the rest.
- The time frame menu, the settings dialog and the chart clock on screen: phase I6.

## Tests

**Shared cases** (218 lines, both sides): 12 valid sets of settings and 17 that must be refused; 34 time frame texts and 38 that must be refused; 16 days; 50 shown-or-hidden checks; 51 bar boundaries. They cover the checks the design names for this phase:

- Bar boundaries with no session set, including the design's own example (`00:00`, `01:00` and on), a short last bar of the day, a market clock at `+05:30` and a day start on the PC's clock.
- Bar boundaries with a day session of 09:15 to 15:30, including the design's own example (60-minute bars at 09:15 to 14:15, then 15:15 to 15:30) and the hours before and after the session.
- Bar boundaries with a day session and a night session that crosses midnight, with the day by session times (a 4-hour bar from 22:00 to 02:00) and by exchange time (the bar stops at midnight).
- Each Filtering choice at the first and last moment of each session, and Filter weekends on both sides of each midnight.
- The saved values `D`, `W`, `M`, `Q` and `Y`.

Each expected value was worked out by hand and not copied from a program's output. One expected value was then changed on purpose to confirm that both suites fail on it, and restored.

**Rust**, 12 unit tests in `intraday_time.rs`: the shared cases, the limits of every unit, the five letters, strict text, sources and bar lengths, zone and session text, the neutral settings, refusal of invalid settings, PC offsets, times and time frames by every function, segments, bar time, week starts and the chart clock.

**TypeScript**, 15 tests in [intradayVectors.test.ts](../../src/features/intraday/__tests__/intradayVectors.test.ts) and [intradayRules.test.ts](../../src/features/intraday/__tests__/intradayRules.test.ts): the shared cases and the same checks as the Rust tests, and also values a saved file could hold that the types do not allow, exact results at both ends of the supported range, and the calendar against JavaScript's own for every day of that range.

## Checks (agent, cloud copy)

- `rustfmt --edition 2021 --check` on `intraday_time.rs`, `intraday_format.rs` and `database.rs`: PASS
- The 12 new unit tests and the 17 of phase I1, compiled alone with `rustc --edition 2021 --test` and warnings as errors (rustc 1.97.0): PASS (29 passed, 0 failed)
- `clippy-driver` on the same stand-alone build with `clippy::all`: PASS (no warning)
- `npm run typecheck:renderer`: PASS
- `npm test`: PASS (369 files passed, 1 skipped; 2,799 tests passed, 1 skipped)
- `npm run build:renderer`: PASS
- `git diff --check`: PASS
- `cargo check` and `cargo test` inside the app crate: **not run in the cloud copy**, which lacks the system libraries the Tauri shell needs to compile. The new module uses the standard library and `intraday_format.rs` only, so the two were compiled and tested alone. GitHub's "Rust Compile and Test CI" and "Rust Rustfmt CI" workflows compile and test them inside the crate for this pull request.
- GitHub on PR #274: PASS (all nine checks).
- On-screen check on Windows: none applies; the app does not change.

## Owner steps

1. Review and merge the pull request once GitHub's checks pass. **Done:** merged as `a3444f1`.
2. Pull `main`. A rebuild of the portable build is not needed for this phase alone, because the app does not change.
3. Say when to start phase I3 (tick CSV import). **Done:** he said "Start I3, header covered", which also settles that the file checksum covers the header; see the [phase I3 record](2026-12-18_IEOD_I3_TICK_CSV_IMPORT.md). The weekend point above still waits for his word, before phase I6.
