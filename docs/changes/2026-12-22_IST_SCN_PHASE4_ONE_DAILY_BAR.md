# Scanner Phase 4: one daily bar for every scan — 22 December 2026 IST

Branch `claude/scanner-phase4-daily-bar`, stacked on `claude/scanner-phase3b-patterns`, draft pull request. Not merged. Source: the Scanner audit at `68113195`, findings N-05, N-06 and N-15, and decision 6 of its list.

## What changed

- **N-05, two different daily bars.** One function, `reads_built_daily`, now chooses the daily bars of a symbol for the chart, the TypeScript scanner, the scoring step and the native scanner. The symbol's own daily bars win. Bars built from intraday data are read when "Daily charts read" is set to always, or when the symbol has no daily bars of its own.
  - A symbol that holds only intraday data can now be scanned natively. It used to fail there.
  - A symbol that is listed but has no daily bars now shows its built bars on the daily chart. It used to be empty.
- **N-06, old scan results after a rebuild.** The scan cache state now holds which daily bars are read, the built file's size and time, and its unfinished day. The state version is raised, so the first scan after this update is a full one.
- **N-15, an unfinished day.** The built file's row now says when its last bar was stored. If that was before the day's session was over, both scanners leave the day out. The chart still shows it. A rebuild without newer trades does not finish the day.
- **The window says so.** The data warnings name the symbols that were read from built bars, which are not adjusted, and the days that were left out. Such rows carry a "Built bars" note, and the price label says that some symbols are unadjusted.

## Daily charts follow the settings at once (23 December, after Windows check 15)

The owner's check 15 found that a daily chart kept its old bars after "Daily charts read" was set to always; only a restart changed it. The scanner read the built bars at once.

The settings window told daily charts to read again only when the save had built or removed a daily file. When the built file is there already and current, "always" only chooses it, so nothing is built and the chart kept the bars it held, adjusted and raw separately. Session times, the market time zone and "Daily bars use" build the files again when they change the bars, so they missed it only when that build failed or had to wait.

Now every save in Intraday Settings, also the removal of an exchange's own copy, drops the kept daily bars and reads open daily charts again, as an import does. The owner approved this fix on 23 December.

- New `applySavedIntradaySettings` in `src/features/intraday/intradayViewSettings.ts`, called by `IntradaySettingsDialog.tsx`.
- `src/store/__tests__/intradaySettingsDailyChart.test.ts` runs the real chart store on the real bridge: always and back, adjusted and raw, a second symbol, and the other three settings. It fails on the rule before.
- `a_built_daily_file_that_is_current_is_chosen_without_being_built_again` in Rust confirms that such a save builds and removes nothing.

## When a day is over

At the end of the last session set in Intraday Settings, or at midnight on the market's clock when no session is set. So set the day session: without it, ticks imported at 16:00 count as an unfinished day until later data is imported. Changing the session times takes effect on the next scan, with nothing to rebuild.

## What did not change

With the default setting, a symbol that has its own daily file is scanned on the same bars as before. No rule, score, price or stored market file changed. No table or column was added: the stored time is kept in the text field that already says what a built file was made from. No dependency was added.

## Known limits

- A file that stops early but is imported after the session is over counts as a full day. Nothing in the data tells the two apart.
- A day that was built before this update counts as finished until its symbol is imported again.
- Only the last day can be unfinished. A half day followed by later days stays as it is.
- The chart does not mark an unfinished day. The Custom Formula scan leaves the day out, without a message.
- The note "Differs from ticks" from the audit is not part of this phase.

## Checks run in the Linux cloud workspace

- `npm run typecheck:renderer`: PASS.
- Full `npm test` run, in two halves: PASS (3,582 tests, 1 skipped).
- `cargo test --lib`: 1,881 PASS, 1 FAIL. `resolves_standard_archive_paths` expects Windows path separators and cannot pass on Linux. This branch does not touch it.
- `rustfmt --check`: PASS.
- Not run: the Windows app, a portable build, the actual database.

## Windows checks

Use a copy of the database.

1. With the default setting, run a Daily Scan before and after this branch. The matches should be the same, apart from the pattern changes of Phase 3.
2. Set "Daily charts read" to always for an exchange with ticks. Scan one symbol that has both kinds of daily bars. Expect the "Built bars" note, and the same last close as on its daily chart. Keep the daily chart open while you save: it should show the built bars at once, with Adj on and off, and the daily file again when you set it back.
3. Import more ticks for that symbol and scan again. Expect a new scan, not the cached result.
4. With the day session set, import ticks that end at 11:00 today, before the session closes. Expect today on the chart, and a warning that today was left out of the scan.
