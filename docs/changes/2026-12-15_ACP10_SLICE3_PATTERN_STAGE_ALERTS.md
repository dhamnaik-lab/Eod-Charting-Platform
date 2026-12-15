# ACP-10 Slice 3: Chart-Pattern Stage-Transition EOD Alerts (15 December 2026 IST)

- **Working tree:** `.claude\worktrees\new-session-52fbd1`, on `fix/scanner-target-symbols-and-ui-polish` (base `main @ 14831ad`). Uncommitted at the time of writing, alongside the scanner target-symbol fix, ACP-07 Batch 1 and ACP-10 slices 1 and 2.
- **Scope:** a new optional alert rule type, `pattern_stage`, that fires when a chart pattern changes lifecycle stage on the latest completed bar. Renderer only; no Rust change.
- **Not touched:** `eod_data/`, `eod_adjusted/`, the core database schema, `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `ChartCanvas.tsx`, `Cargo.toml`, `Cargo.lock`, `build-info.json`, `lifecycle.ts`.
- **Pre-edit backup:** `backups/pre_opencode_changes_20261215_201534_acp10_slice3_stage_alerts`

## How a transition is detected

`src/features/chartPatterns/stageTransitions.ts` compares, for each enriched pattern result of a symbol, the stage **as of the previous completed bar** with the stage **as of the latest bar**. Both come from bars alone:

- **Pattern confirmed on an earlier bar:** its lifecycle is replayed with `evaluatePatternLifecycle(..., { asOfDate: previous bar })`.
- **Pattern detected on the latest bar** (a developing candidate, or a breakout confirmed today): the earlier stage is whatever developing-stage detection reports for the same pattern on the bars up to the previous bar.

A transition is therefore reported on exactly one bar, the bar it happens on, whatever the scan cadence. Nothing after the latest bar is read, and no stored state from earlier scans is used.

## Rule type

`EodAlertConditionType` gains `pattern_stage`, with `patternTransition` set to one of:

| Preset | From (previous bar) | To (latest bar) |
|---|---|---|
| `developing_to_near_breakout` | developing | near-breakout |
| `near_breakout_to_breakout` | near-breakout | breakout or confirmed |
| `confirmed_to_retest` | breakout or confirmed | retest |
| `confirmed_to_target_reached` | breakout, confirmed or retest | target-reached |
| `confirmed_to_failed` | breakout, confirmed or retest | failed |

- `scannerId` optionally limits a rule to one pattern; scope and frequency work as for other rules.
- Suppression uses the existing `ruleId:exchange:symbol:date` key with the latest bar date, so `once_per_symbol_date` gives at most one trigger per rule, symbol and bar, even if two patterns on that symbol change stage on the same bar.
- Rules round-trip through settings as `pattern_stage`; an unknown transition value is kept as `null` and never fires.

## Where it runs

- **Evaluated by a normal scan on the Run tab**, after chart-pattern enrichment, and only when at least one enabled `pattern_stage` rule exists. The triggers are saved with the scan's other alert triggers and history, behind the same database-switch guard.
- **Not evaluated by "Run alert scan".** That path does no chart-pattern enrichment.
- The native alert classifier skips `pattern_stage` rules, so they never force a TypeScript fallback.
- Any enabled alert rule, including this type, still bypasses the slice 2 scan cache.

## What changed

- **New `src/features/chartPatterns/stageTransitions.ts`.**
- **`src/features/alerts/eodAlerts.ts`:** the rule type, presets, `createPatternStageAlertRule`, `evaluatePatternStageEodAlertRules`, `hasEnabledPatternStageAlertRule`, formatting and normalization.
- **`src/features/scanner/scannerChartPatternEnrichment.ts`:** optional `collectStageTransitions` input and `stageTransitions` output.
- **`src/features/scanner/nativeScannerRun.ts`:** the classifier and pre-check skip the new type.
- **`src/components/ScannerWindow.tsx`:** trigger evaluation in the default run, and a "Pattern stage alert" row in the Alerts section to add a rule for a chosen transition.
- **`src/components/AlertManagerWindow.tsx`:** "Pattern stage" label and type filter option.

## Known limitations

- **Post-breakout transitions need the pattern in the scan results.** A latest-bar scan only returns patterns confirmed on the latest bar, so `confirmed_to_retest`, `confirmed_to_target_reached` and `confirmed_to_failed` can only fire in a historical search, where earlier breakouts are in the results. The two pre-breakout presets work in a latest-bar scan when "Include developing" is on.
- **A build without this change reads a `pattern_stage` rule as a price rule with no value.** It should not fire, but the rule would be rewritten as a price rule if that build saves settings.
- **Not verified in the running app.** Coverage is unit tests and a source-contract test.
- The Alerts section only creates rules for any pattern; limiting a rule to one pattern is supported by the rule format but has no control yet.

## Verification

- `npm.cmd run typecheck:renderer` — **PASS**
- `npx vitest run` (full suite) — **PASS** (335 passed | 1 skipped files; 2,545 passed | 1 skipped tests), including 13 new tests in `patternStageAlertsACP10.test.ts`
- `npm.cmd run build:renderer` — **PASS**
- `git diff --check` — **PASS**
- No Rust source changed in this slice.
