# Where the Work Stops on 19 December 2026, and Recommendations (IST)

**Why this note:** on 19 December the owner wrote "now we are going to hold if anything remaining. Because out of credit almost. Update the remaining docs and you recommendation if anything." This change touches documents only. Nothing is being built, and nothing starts again without his word.

## What is on `main @ c27ee3c`

- **Intraday data, design phases I1 to I8,** and the three gaps and the busy-day read found in the design review (PRs #272 to #286).
- **The one import screen, phases N1 to N4** (PRs #287 to #289 and #291): File > Import Data is the only import entry, with one exchange field, one Import button and one report.
- **Charts and the symbol list after an intraday import** (PR #290).
- **A minimized window keeps its contents, for every floating window** (PR #292).

## What the owner has seen on Windows

On 19 December he merged PR #292 (`main @ c27ee3c`), pulled, rebuilt and wrote "Done. Checked". His screenshots show, in the database "Intraday Database Test": File > Import Data with a 1-minute file of BAJAJ-AUTO, exchange NSE; the window minimized and restored with the time zone and the rule for a stored minute still set; one press of Import storing 92,949 of 92,949 rows with none rejected; the side panel going from two NSE symbols to three with BAJAJ-AUTO listed without a restart; a 1-minute chart of BAJAJ-AUTO.

Earlier the same day he checked phase I8 (a 10 ranges chart of BTCUSD), File > Intraday Settings with the spike filter and stored-data sections, and a one-day BTCUSD tick import.

## Not reported as checked on Windows

1. **A mixed pick:** a daily file and an intraday file picked together and imported with one press, daily bars first. This is the one part of phase N3 no one has seen run. The screen's one report table is also not in his screenshots.
2. **A daily chart after an intraday import:** with a D chart of a symbol open, an intraday import of new days should show them without a restart (PR #290). The symbol list half of that fix is seen.
3. **File > Intraday Settings without the sideways scroll bar,** and intraday charts at tick, second and range time frames after the busy-day read (PRs #285 and #286).
4. Windows other than Import Data after a minimize and restore.

## Open decisions, his

1. Whether "Filter weekends" keeps the hours after midnight of a Friday night session.
2. The intraday design's line that defaults D1 to D11 are "still to be approved". They are what the code does.
3. Midnight-stamped daily files (default E7 of the import design) are still "not decided" by the detection and are left out unless he picks a kind.

## Recommendations

In the order they are worth doing when work starts again.

1. **Try the mixed pick first.** It costs nothing to build and is the last unseen behavior of the import screen. If the run stops after the daily part or the report is wrong, that is the next fix.
2. **Keep one database per market, or set the market time zone.** A database has one market time zone, taken from the first intraday file imported into it. "Intraday Database Test" took UTC from the BTCUSD file, and the NSE files were then imported into it. Their bars are stored right, since storage is always UTC, but the trading day of that database follows UTC. For real use, import NSE data into a database whose market time zone is +05:30 (File > Intraday Settings), and keep crypto in its own.
3. **Decide the two design points above** before more intraday work, so the design's status line can say approved.
4. **Small cleanups, each one small change:** remove the two old import window shells that nothing opens since phase N4; read the side panel's symbol list again after a daily import (it is read again only after an intraday import); check whether saving only "Daily charts read" in File > Intraday Settings reloads open daily charts (not checked).
5. **A live-window test tool for the renderer.** Twice this week a fault was found only on his PC (the stale chart after an import, the minimize). The repo's tests render markup and cannot press a button. A browser-based test run would catch this kind of fault before a rebuild; it needs a new development dependency, so it is his decision.
6. **Plugins next, as he has said.** The intraday and import code names no market. Other parts of the core still do: the side panel's symbol list shows NSE and BSE buttons in a database that also holds CRYPTO symbols, as his screenshot of 19 December shows. A list of every place where the core still names a market is the first step of the plugin work. That list was not made here, and no further decoupling was started.

## Limits of this note

Nothing here was run again for this change. The list of what he saw comes from his messages and screenshots of 19 December.
