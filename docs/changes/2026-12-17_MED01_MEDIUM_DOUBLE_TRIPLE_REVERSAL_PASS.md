# MED01: Medium Double/Triple Top and Bottom pass (17 December 2026 IST)

## Status

**Implemented on branch `claude/medium-reversal-pass`** (cut from `origin/main @ f67931f`; independent of ESC01, PR #252). Owner-approved design ("Medium pass first", 17 December 2026). TypeScript and Rust detectors changed together. The agent ran only `rustfmt --edition 2021 --check` on the two changed Rust files (PASS); it ran no tests, builds or app runs. The owner runs the chained command. Awaits the owner's full portable rebuild for an on-screen check.

## Finding

On TCS (daily) the owner saw a Double Bottom with lows around early July and early October 2026 and a breakout around late October. The toolbar scan did not report it; it reported a small Double Bottom from November 2025 instead. Reading the detector showed why:

- `evalComparablePivotSetup` (`src/features/chartPatterns/setups.ts`) serves Double Bottom, Double Top, Triple Bottom and Triple Top, and their developing versions.
- The **short** pass compares only the last two (or three) minor pivots (2 bars either side) and needs the latest bar within 8 bars of the last pivot. On a wide pattern the last minor pivots are wiggles inside the final leg, not the real lows.
- The **major** pass needs 260+ bars of history and pivots 120 to 460 bars apart.
- A pattern with pivots roughly 20 to 120 bars apart, or with a breakout more than 8 bars after the last pivot, was found by neither.

The TCS bar counts were estimated from screenshots, not measured on data.

## Change

A third, **medium** pass, tried last (short, then major, then medium). It runs only when the other two found nothing, so every existing match is unchanged.

| Rule | Short (unchanged) | Medium (new) | Major (unchanged) |
|---|---|---|---|
| Bars looked at | 180 | 240 | 500 |
| Minimum history | 12 | 60 | 260 |
| Pivots | local, strength 2 | swing pivots, scales 5 and 10, ATR(14) x 2 | swing pivots, scales 5, 10, 20, ATR(14) x 2 |
| Pivots within | 3% (triple 2.5%) | 3% (triple 2.5%) | 3.5% (triple 3%) |
| Spacing between pivots | 3+ | 10+ | 15+ |
| First-to-last pivot span | up to 140 | 20 to 140 | 120 to 460 |
| Latest bar after last pivot | up to 8 bars | up to `min(25, max(8, floor(span * 2 / 5)))` bars | up to 25 bars |
| Minimum reaction depth | 2.5% | 4% | 4% |

Everything else is shared and unchanged: symmetry ratio, reaction comparability, the close beyond the neckline and the 5% prior trend (both in the handlers).

- `src/features/chartPatterns/constants.ts`: `MEDIUM_REVERSAL_*` and `MEDIUM_PIVOT_SCALES`.
- `src/features/chartPatterns/setups.ts`: `evalComparablePivotSetup` takes `'short' | 'medium' | 'major'`; `latestComparablePivotSetup` tries medium last.
- `src-tauri-shell/src/native_scanner/chart_patterns.rs`: the same constants, `ComparablePivotScale` and pass order.
- Horn patterns reuse the setup but accept pivots at most 8 bars apart, so the medium pass adds no Horns.

## Effects to expect

- More Double/Triple Top and Bottom results in the toolbar scan, the Daily Scan, scanner cards and developing ("near breakout") results.
- History scans do one more pass per bar for these four patterns when the other two passes fail.
- TCS is not guaranteed: if a pullback in the final leg counts as a swing low, or the breakout came more than 25 bars after the second low, the medium pass still rejects it. A found pattern still needs the chosen sensitivity's quality score.

## Tests

- New `src/features/chartPatterns/__tests__/mediumReversalPassMED01.test.ts`: a 115-bar Double Bottom (lows 65 bars apart, breakout 19 bars later) is found with pivots at bars 30 and 95; no match one bar before the neckline close; no match when the breakout is 41 bars late; the mirrored Double Top is found; a 150-bar Triple Bottom is found.
- New Rust test `native_scanner::parity::med01_medium_reversal_pass_matches_typescript_parity` with the same bars and expectations.
- Existing chart-pattern and scanner parity suites are part of the owner's command. **Risk:** a committed parity fixture that was a "no match" for one of these four patterns could now match in both engines; if so, the fixture needs regenerating with its generator, as a follow-up step.

## Validation

- `rustfmt --edition 2021 --check src-tauri-shell/src/native_scanner/chart_patterns.rs src-tauri-shell/src/native_scanner/parity.rs`: **PASS** (agent, 17 December 2026).
- Renderer build, typecheck, Vitest and `cargo test`: owner's command; results to be recorded.
- `scripts/Invoke-EOD-SharedCargo.ps1` rejects a worktree root, so the Rust tests use the documented direct form with the shared primary `target` (`cargo test --offline --locked --manifest-path src-tauri-shell\Cargo.toml --target-dir "E:\TA Projects\EOD Charting Platform\target" --lib native_scanner:: -- --test-threads=1`), which needs the owner's approval.

## Backup

`backups/pre_opencode_changes_20261217_025550_med01` (inside the worktree).

## Remaining acceptance

- Owner's command passes and commits.
- Full portable rebuild (the Rust shell changed), then on TCS daily: tick only Double Bottom (W), loose sensitivity, Latest completed or History, and check for the July to October 2026 pattern.
