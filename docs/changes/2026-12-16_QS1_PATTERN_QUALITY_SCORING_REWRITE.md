# QS-1: Chart-Pattern Quality Scoring Rewrite (16 December 2026 IST)

Slice 1 of the pattern quality-scoring rework planned in
`docs/plans/NEXT_THREAD_PROMPT_2026-12-16_PATTERN_QUALITY_SCORING.md`. Scores and ranking only:
detection, the parity fixtures, `MAX_RULES = 120` and the 105 pattern ids are unchanged.

## Status

**Implemented, not verified.** The agent ran no test, typecheck or build. The change is
unverified until the owner runs the commands below and reports the result.

## Diagnosis (measured before the change)

The cache file `EOD DATABASE\cache\pattern_scan_cache.sqlite` held the 893-symbol Daily Scan
(ruleset version 1, adjusted basis, bar of 11 December 2026): 2,483 chart-pattern setups on
835 symbols. Read read-only:

- Quality score: median 80, p10 71, p90 86, minimum 55. 2,019 setups (81%) scored 75 or more;
  every setup scored 55 or more.
- Saturated components: trendline fit mean 96.5, geometry 89.9, pivot touches 88.8,
  proportions 85.8 (standard deviation 6). Together they are 65% of the weight.
- Causes: closes measured against the detector's own trendlines; geometry completeness set by
  the pattern type's line count; pivot touches took `max(pivot count, touches)` with a
  1.5%-of-price tolerance summed across lines; duration and height bands that almost every
  pattern meets; step buckets with high floors, giving a realistic minimum near 70.
- The handler's fixed `confidence` took no part in the score except as a fallback when the
  bar span cannot be resolved (correlation with quality 0.24).
- Scoring is TypeScript-only enrichment (`enrichScannerChartPatternResults`). The Rust native
  scanner emits only `confidence` as `score`, so no Rust code and no parity fixture changes.

## What changed

`src/features/chartPatterns/qualityScoring.ts` — the seven components were rewritten as
continuous, per-occurrence measures (weights unchanged: 25/15/15/15/10/10/10):

| Component | Now measures |
|---|---|
| geometry | share of interior closes within 0.1 ATR of the boundaries (60%); range contraction, last third vs first third, for triangle, wedge, flag, pennant, range, coil, diamond, high-tight-flag and cup-handle shapes (40%) |
| pivotTouches | distinct high/low touches within 0.2 ATR, at least 3 bars apart, scored on the weaker boundary (single boundary: minus 10) |
| trendlineFit | median ATR distance of non-anchor pivots from their boundary (50%) and mean wick overshoot beyond the boundaries (50%) |
| volumeBehavior | before a breakout: second-half vs first-half pattern volume; on a breakout: 70% breakout-bar volume vs the 50-bar median, 30% dry-up; zero volume = 50 (was 60) |
| priorTrend | aligned move into the pattern in ATR per square-root bar; neutral = 50 (was 65) |
| proportions | pattern scale by span (60%; micro patterns score low) and height in ATR (40%) |
| breakoutStrength | after a breakout: clearance, body ratio and close location; before one: distance to the trigger and tightness of the last five bars |

- A weakest-link cap: if geometry, pivot touches or trendline fit is below 40
  (`QUALITY_STRUCTURE_GATE`), the score is capped at 72 (`QUALITY_GATED_MAX_SCORE`).
- Breakout vs pre-breakout is decided from the close on the scored bar against
  `breakoutLevel`/`necklineLevel`, so scoring stays strictly causal. The interior span keeps the
  last bar before a breakout and drops it after one.
- `confidence` is still left untouched and still not used.

Also changed:

- `src/features/chartPatterns/types.ts` — breakdown field comments only.
- `src/features/scanner/patternScanCache.ts` — `PATTERN_SCAN_RULESET_VERSION` 1 -> 2, so cached
  version-1 scores are not reused.
- `src/features/scanner/__tests__/patternScanCacheACP10.test.ts` — pinned version 2; fixture hash
  unchanged (no detection change).
- `src/features/chartPatterns/__tests__/qualityScoringAndOverlapACP04.test.ts` — zero-volume
  value 60 -> 50; the clean setup must score at least 75 and the noisy one under 55 and under
  the cap; new tests: an ordinary 12-bar pre-breakout rectangle scores under 75, and the
  score ignores the detector's confidence.

## Intentionally not changed

- Detection, developing-stage detection, lifecycle, overlap resolution, Rust, parity fixtures.
- Daily Scan floors (75/55) and the chart toolbar's sensitivity floors (75/55): reconsidered in
  slice 2 once the new distribution is measured.
- Daily Scan de-duplication: slice 3.
- `HANDOFF.md` and `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md` (owner edits pending in the
  primary checkout).

## Risks

- Scores drop everywhere. Chart toolbar Conservative/Balanced and the Daily Scan floors will
  show fewer patterns until slice 2 calibrates them. The toolbar default (Aggressive, 0) is
  unaffected.
- The breakpoints are designed, not yet calibrated on real data. Expected target: median near
  50, about 10% at 75 or more.
- Patterns whose boundary comes only from a zone or a single level get a single-boundary touch
  score; head-and-shoulders style shapes with an upper line through the shoulders may see the
  head counted as a large pivot residual.
- Old (version 1) cache entries stay in the sidecar file but are no longer read.

## Owner validation (PowerShell 7, from the worktree)

Check and commit:

```powershell
Set-Location "E:\TA Projects\EOD Charting Platform\.claude\worktrees\new-session-52fbd1" && npm.cmd run typecheck:renderer && npx.cmd vitest run src/features/chartPatterns/__tests__/qualityScoringAndOverlapACP04.test.ts src/features/scanner/__tests__/patternScanCacheACP10.test.ts src/features/chartPatterns/__tests__/multiScaleMajorBasesACP04C.test.ts src/features/chartPatterns/__tests__/acp07NewPatternFamilies.test.ts src/features/chartPatterns/__tests__/developingAndLifecycleACP05.test.ts src/components/__tests__/ScannerWindowLifecycleACP06.test.ts src/components/__tests__/ScannerChartRouting.test.ts src/features/scanner/__tests__/dailyScanDS1.test.ts && git add src/features/chartPatterns/qualityScoring.ts src/features/chartPatterns/types.ts src/features/scanner/patternScanCache.ts src/features/scanner/__tests__/patternScanCacheACP10.test.ts src/features/chartPatterns/__tests__/qualityScoringAndOverlapACP04.test.ts docs/changes/2026-12-16_QS1_PATTERN_QUALITY_SCORING_REWRITE.md && git commit -m "feat(scanner): QS-1 rewrite chart-pattern quality scoring to discriminate setups" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

Then rebuild the portable app from the primary checkout and run one Daily Scan of the
893-symbol universe with the floor set to Everything. The agent then reads the new
version-2 cache entries (read-only) for slice 2 calibration.

## Backup

`backups\pre_opencode_changes_20261216_013014_quality_scoring_slice1` in the worktree.
