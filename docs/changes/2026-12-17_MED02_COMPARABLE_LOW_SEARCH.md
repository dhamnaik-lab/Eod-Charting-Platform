# MED02: Comparable-low search in the medium Double/Triple pass (17 December 2026 IST)

## Status

**Implemented on branch `claude/med02-comparable-low-search`** (cut from `origin/main @ 4e8c625`, after MED01 #253). Owner-approved design (17 December 2026). TypeScript and Rust detectors changed together. The agent ran only `rustfmt --edition 2021 --check` on the two changed Rust files (PASS). It ran no tests, builds or app runs; the owner runs the chained command. Awaits the owner's full portable rebuild for an on-screen check.

## Finding

After MED01 the owner rebuilt and scanned TCS daily (Double Bottom only, Aggressive, History). The scan reported only a small W (29 Sep and 8 Oct 2026, completed 13 Oct, Q56), not the W of July to October.

Read-only check on `EOD DATABASE/eod_data/NSE/TCS.eod` (raw prices), with the medium pass recomputed in a scratch script:

| | Date | Price |
|---|---|---|
| Bottom 1 | 2026-07-01 | low 1,976.8 |
| Neckline (highest high between) | 2026-07-30 | high 2,495.0 |
| Swing low inside the W | 2026-08-19 | low 2,258.3 |
| Bottom 2 | 2026-09-29 | low 2,032.4 |
| First close above the neckline | 2026-10-21 | close 2,529.0 |

Every medium rule passes for 1 Jul and 29 Sep. The pass failed only because it compared the **last two swing lows** (19 Aug and 29 Sep, 10% apart). MED01's design assumed nothing dips between the two bottoms.

## Change

In the **medium** pass only, when the existing last-pivots check fails:

1. Keep the latest swing pivot of the kind (the second bottom, or top).
2. Walk back through earlier swing pivots of that kind, nearest first, while the span stays within 140 bars. For Triple patterns, walk back through pairs.
3. Accept the first candidate set that passes both checks:
   - no bar strictly between the first and last pivot trades beyond the outermost pivot (below the lowest bottom, or above the highest top);
   - every existing comparable-pivot rule passes, unchanged (tolerance, spacing, span, breakout window, reaction depth, symmetry, reaction comparability, intervening depth).

- `src/features/chartPatterns/setups.ts`:
  - the rules moved into `comparablePivotsValid`, unchanged;
  - new `noBarBeyondPivots`;
  - the search runs in `evalComparablePivotSetup` for `'medium'` only.
- `src-tauri-shell/src/native_scanner/chart_patterns.rs`: the same as `comparable_pivots_valid`, `no_bar_beyond_pivots` and the medium search.
- The short and major passes are unchanged, and so is the medium last-pivots check; the search runs only after all three fail. Existing matches cannot change; only new ones are added.
- The major pass has the same last-pivots limitation and is deliberately left unchanged.

## Tests

- New `src/features/chartPatterns/__tests__/comparableLowSearchMED02.test.ts`:
  - a W with a higher dip between its bottoms is found (pivots 30 and 95, neckline 104.6);
  - the same W with a dip below the bottoms is not found;
  - the mirrored M is found;
  - **real TCS daily bars**: 300 bars to 22 Oct 2026 give bottoms 1 Jul and 29 Sep with neckline 2,495.0. One bar earlier (21 Oct) the short pass still reports its small W of 29 Sep and 8 Oct.
- New fixture `src/features/chartPatterns/fixtures/tcsDailyMED02.v1.json`: 300 raw NSE TCS daily bars, 2025-08-05 to 2026-10-22, read from the local database.
- New Rust test `native_scanner::parity::med02_comparable_low_search_matches_typescript_parity`: the same synthetic cases, and the same TCS fixture via `include_str!`.
- **Risk:** a committed parity fixture whose "no match" case now matches in both engines would fail the TypeScript parity suite; it would then need regenerating with its generator.

## Effects to expect

- TCS daily: the July to October W is reported from 22 Oct 2026. On 21 Oct the small W still wins, because the short pass runs first. With "Avoid overlaps" on, overlapping results may hide one of the two.
- More Double/Triple Top and Bottom results in the toolbar scan, the Daily Scan, scanner cards and developing results.
- The search costs a little more time, only on bars where every other check already failed.

## Validation

- `rustfmt --edition 2021 --check` on the two changed Rust files: **PASS** (agent).
- Renderer build, typecheck, Vitest and focused `cargo test`: owner's command; results to be recorded in the PR.

## Backup

`backups/pre_opencode_changes_20261217_104657_med02` (inside the worktree).

## Remaining acceptance

- Owner's command passes and commits.
- Full portable rebuild, then TCS daily, Double Bottom only, History (study): a Double Bottom with bottoms on 1 Jul and 29 Sep 2026.
