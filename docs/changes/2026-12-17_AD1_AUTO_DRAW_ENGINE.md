# AD1: Auto Draw engine (17 December 2026 IST)

## Status

**Implemented on branch `claude/ad1-auto-draw-engine`** (cut from `origin/main @ 4e8c625`; independent of MED02 #254). Owner-approved design ("Approve, start AD1", 17 December 2026). This is stage AD1 of Auto Draw: the engine only, with no UI. AD2 (toolbar button, preview, apply) follows separately. Renderer only; no Rust, database, settings or existing-file change. The agent ran no tests, builds or app runs; the owner runs the chained command.

## Why

The owner showed Bongchan.com's one-click Auto Drawing, which draws well at any zoom. Notes on that site's shipped client (`E:\AI-Projects\General info\Bongchan.com\bongchan-source\AUTODRAW.md`) show it draws structure (trendlines, channel, levels, zones, Fibonacci) from a zigzag whose size adapts to the visible bars. It does not recognise named patterns.

AD1 is an independent implementation of that general approach, written from standard technical-analysis techniques, with this project's own rules and tests. **No code from that site was copied or ported.**

## Change

New folder `src/features/autoDraw/`:

- `engine.ts`: pure functions over the bars on screen.
  - `resolveAutoDrawRange`: the visible bars, clamped to the data. At least 60 bars (extended back from the right edge), at most 800, and null under 30.
  - `averageTrueRange`: the mean true range over that range.
  - `zigzag` / `adaptiveSwings`: the reversal threshold is k x ATR, with k from 1.5, 2, 3, 4, 6, 8, 12, 16. It uses the first k with at most 10 confirmed swings, so zooming out gives bigger swings. The last extreme is kept unconfirmed.
  - `clusterSwings`: swing prices within 0.6 x ATR merge.
  - `findZones`: clusters with 3+ touches, at most 3, at least 0.8 x ATR tall.
  - `findLevels`: other clusters with 2+ touches; the nearest 2 support below and 2 resistance above the last close.
  - `findTrendlines`: the best rising support line (through swing lows) and the best falling resistance line (through swing highs). Closes between the two anchors may cross by at most 0.25 x ATR. The score is touches (within 0.3 x ATR), then recency and length.
  - `findChannel`: the best trendline plus a parallel line through the farthest opposite swing, needing 2+ opposite touches within 0.5 x ATR. The channel's base line is not repeated as a trendline.
  - `findKeyLevels`: the range high and low and the last confirmed swing high and low, skipping any within 0.4 x ATR of a shown level.
  - `findFib`: from the earlier to the later of the range low and high.
  - `analyzeAutoDraw`: runs everything and also reports the change % and the swing structure.
- `toDrawings.ts`:
  - `buildAutoDrawItems` turns an analysis into normal unlocked app drawings: `ray`, `channel`, `horizontalRay`, `rect` and `fib`, each with bar timestamps. Every item has a group and a panel label.
  - `describeAutoDraw` gives the one-line summary.
- `index.ts`: re-exports both.

Not included (by design):
- Elliott waves, liquidation levels and order walls.
- Any UI, store or toolbar change (AD2).
- Use of the swings by the pattern scanner (later).

## Tests

New `src/features/autoDraw/__tests__/autoDrawEngineAD1.test.ts`:
- range clamping;
- zigzag alternation;
- adaptive swing size: a wide view uses a larger multiplier than a narrow one;
- support and resistance zones of a sideways range;
- a rising channel, its Fibonacci direction and swing structure;
- drawing conversion: kinds, timestamps, unique ids, unlocked;
- real TCS and INFY bars for the 2026 view (1 Jan to 16 Dec 2026):
  - TCS swing lows on 1 Jul (1,976.8) and 29 Sep (2,032.4), multiplier 4;
  - INFY swing lows on 1 Jul and 29 Sep, forming a support level at about 981.4 with 2 touches.

New fixtures in `src/features/autoDraw/fixtures/`: `tcsDailyAD1.v1.json` and `infyDailyAD1.v1.json`. Each holds 300 raw NSE daily bars, 2025-09-30 to 2026-12-16, read from the local database.

The expected values were worked out with a scratch Python replay of these rules on the same bars. The owner's Vitest run is the real check.

## Validation

Owner's command: renderer build, typecheck, focused Vitest, commit. Results to be recorded in the PR.

## Backup

None needed: AD1 only adds new files.

## Next

AD2: the Auto Draw toolbar button, preview overlay, panel (summary, group checkboxes, Apply all / Apply selected / Cancel, Escape), applying through the existing add-drawing path, and a full portable rebuild for the on-screen check.
