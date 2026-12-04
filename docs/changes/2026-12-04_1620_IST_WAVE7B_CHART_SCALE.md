# Wave 7b: chart scale (4 December 2026, IST)

Branch `fix/wave7b-chart-scale-20261205` from `main` `0dcb853`. Findings: AUD-E-03, AUD-E-04 (Medium). AUD-E-02 is still open.

## Changes

- AUD-E-03: in `buildScaleY` (`src/engine/ScaleManager.ts`), when Log is on and the usual linear padding would push the bottom to zero or below (high about 21 times the low) but the real visible minimum is positive, the padding is added in log space instead. Log stays on. Charts where the old padding was already positive are unchanged. Truly non-positive values still fall back to linear.
- AUD-E-04: `niceYTicks` no longer forces a range of at least 1. The floor is `max(range, abs(mid) * 1e-4, 1e-6)`, so a stock near Rs 3 or an oscillator with a small range gets several labels.

Unchanged: viewport, time-axis ticks, manual price ranges, Fibonacci geometry, all `src/platform/*` calls. No Rust change.

## Validation

| Check | Result |
|---|---|
| `npm.cmd run typecheck:renderer` | PASS |
| `npx.cmd vitest run --dir src src/engine` | PASS, 76 files, 436 tests |
| `npx.cmd vitest run --dir src` (full) | PASS, 299 files passed, 1 skipped; 2,301 tests passed, 1 skipped; no `tmp/` paths in the log |

New tests (`ScaleManager.test.ts`): Log stays on for a 10 to 400 range with the geometric middle near the pane middle; labels for 3.0 to 3.3 number at least 5 with a step of 0.1 or less; an ordinary 100 to 200 range stays sensible.

Gaps: desktop check on a real chart (a stock over 21x range with Log on; a stock under Rs 5) is still to do. Log: `tmp/fixtures/wave7a/vitest-full-7b.log`.

Backup: `backups/pre_opencode_changes_20261204_161110_wave7b-chart-scale` (2 files).
