# Scanner Phase 3, second part: pattern lengths — 22 December 2026 IST

Branch `claude/scanner-phase3b-patterns`, stacked on `claude/scanner-phase3-results`, draft pull request. Not merged. Source: the Scanner audit at `68113195`, findings N-21 and N-22.

## What changed

- **N-21, one fixed length.** Three patterns were tested at one length that depended on how much history was loaded, so a clear pattern was missed on a stock with a longer history. The TypeScript and the native scanner now try every length in a range:
  - VCP: a base of 24 to 60 bars. The base with the highest pivot is used. If several have it, the one whose pullbacks shrink the most is used.
  - Cup and handle, and inverted cup and handle: 35 to 500 bars in all. The two old lengths are still tried first, then the longest cup that fits. A cup found this way needs at least 30 bars, a depth of 10%, its lowest point in the middle half, and no close beyond its rims by more than 4%.
  - Base on Base: a first base of 25 to 50 bars.
- **N-22, the drawn handle.** The drawing shows the handle and the right rim that were tested. A long cup was drawn with a 4-bar handle whatever was tested.
- `PATTERN_SCAN_RULESET_VERSION` is 4, so stored pattern scan results are not reused.

## Expect more matches

These patterns now match more often. On 60 made-up random price series (28,860 days in all) the matches changed as below. This is not market data, so the real change will differ.

| Pattern | Before | After |
| --- | --- | --- |
| Cup and handle | 1,215 | 2,232 |
| Inverted cup and handle | 1,119 | 2,108 |
| VCP | 1 | 15 |
| Base on Base | 176 | 412 |

The same run took 3.5 seconds in place of 0.8 for these four rules in TypeScript. All 61 chart rules together were not timed.

## What did not change

Every other pattern, price basis, alerts, stored files and the database schema. No dependency was added.

## Checks run in the Linux cloud workspace

- `npm run typecheck:renderer`: PASS.
- Full `npm test` run, in two halves: PASS (3,573 tests, 1 skipped).
- `cargo test --lib native_scanner`: PASS (174 tests). A new shared fixture of 98 cases gives the same answer in TypeScript and Rust.
- `rustfmt --check` on the changed Rust files: PASS.
- Not run: the Windows app, a portable build, the actual database.

## Windows checks

1. Run a Daily Scan with all chart patterns on the whole exchange. Write down its time and the matches for VCP, Cup and Handle and Base on Base, before and after this branch.
2. Open five Cup and Handle results and five VCP results on the chart. Check by eye that the shape is a fair example.
3. Open a cup longer than 160 bars and check that the handle box starts right after the right rim.
