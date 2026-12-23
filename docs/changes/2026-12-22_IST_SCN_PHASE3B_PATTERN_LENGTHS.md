# Scanner Phase 3, second part: pattern lengths — 22 December 2026 IST

Branch `claude/scanner-phase3b-patterns`, stacked on `claude/scanner-phase3-results`, draft pull request. Not merged. Source: the Scanner audit at `68113195`, findings N-21 and N-22.

## What changed

- **N-21, one fixed length.** Three patterns were tested at one length that depended on how much history was loaded, so a clear pattern was missed on a stock with a longer history. The TypeScript and the native scanner now try every length in a range:
  - VCP: a base of 24 to 60 bars. The base with the highest pivot is used. If several have it, the one whose pullbacks shrink the most is used.
  - Cup and handle, and inverted cup and handle: 35 to 500 bars in all. The two old lengths are still tried first, then the longest cup that fits. A cup found this way needs at least 30 bars, a depth of 10%, its lowest point in the middle half, and no close beyond its rims by more than 4%.
  - Base on Base: a first base of 25 to 50 bars.
- **N-22, the drawn handle.** The drawing shows the handle and the right rim that were tested. A long cup was drawn with a 4-bar handle whatever was tested.
- `PATTERN_SCAN_RULESET_VERSION` is 5, so stored pattern scan results are not reused.

## Stricter VCP and cup rules (23 December, after Windows check 12)

The owner's Windows check 12 failed on real NSE prices: a rally counted as a VCP pullback, and most cups came back to the rim midway or were a V or a spike. The owner approved these rules on 23 December. They hold in TypeScript and Rust.

- **VCP pullbacks** run from a high to a later low. The first is the deepest fall of the base, the second the deepest after the first low, the third the deepest after the second low. Each is at most 85% of the one before.
- **VCP base** starts on the first high, which is within 3% of the pivot. The first low is the lowest of the base.
- **VCP swings:** price wins back at least half of the first fall, and the highs are at least 5 bars apart. Without this, one-day dips count as pullbacks.
- **VCP drawing:** each T box starts at the high of its pullback and ends at the next high.
- **Cup and handle, both directions, every length and the developing stage:** no close in the middle 60% of the cup comes back within 15% of its depth from the rim, and at least 55% of the closes are in the deeper half. A straight V has 50% there, a spike about 3%, smooth cups 62% to 83%.
- The older hand-drawn cup and inverted cup examples were V-like. They were redrawn as round cups.

Made-up random prices again, not market data. Cups: 31,500 looks. VCP: 300,600 looks.

| Pattern | `main` | Any length, before check 12 | Now | In `main` and now |
| --- | --- | --- | --- | --- |
| Cup and handle | 1,255 | 2,348 | 460 | 185 |
| Inverted cup and handle | 1,161 | 2,279 | 257 | 102 |
| VCP | 9 | 182 | 46 | 3 |

Known limit, not changed: the old fixed 160-bar cup window has no smallest depth, so a very shallow round base can still match there. In a trial on random prices every cup was at least 10% deep.

## Expect more matches than one fixed length (22 December, before the stricter rules)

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
- Full `npm test` run, in two halves: PASS (3,579 tests, 1 skipped) on 23 December.
- `cargo test --lib native_scanner`: PASS (174 tests). The shared fixture now also holds a rally before each high, a mid-cup return, a V and a spike, in both directions, and gives the same answer in TypeScript and Rust. A one-time run of about 2,900 random cases agreed too.
- The new tests fail on the rules before check 12, and removing the round cup test from any one of its places fails them.
- `rustfmt --check` on the changed Rust files: PASS.
- Not run: the Windows app, a portable build, the actual database.

## Windows checks

1. Check 12 again: open the VCP results and at least ten cups of each direction. Look at PVRINOX, COREIN, HINDUNILVR, SHOPERSTOP, TSFINV, VLSFINANCE, ICDSLTD and KSCL first. Expect no rally counted as a pullback and no cup with a return to the rim, a V or a spike. Count the matches, and the symbols that match both cup directions.
2. Run a Daily Scan with all chart patterns on the whole exchange. Write down its time and the matches for VCP, Cup and Handle and Base on Base, before and after this branch.
3. Open five Cup and Handle results and five VCP results on the chart. Check by eye that the shape is a fair example.
4. Open a cup longer than 160 bars and check that the handle box starts right after the right rim.
