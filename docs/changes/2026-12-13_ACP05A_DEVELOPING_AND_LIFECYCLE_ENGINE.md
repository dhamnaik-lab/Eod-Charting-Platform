# ACP-05A — Developing / Near-Breakout Detection & Causal Pattern Lifecycle Engine

Date: 13 December 2026 (IST)
Branch: `feat/acp05-developing-patterns-and-lifecycle` (stacked on `feat/acp04-quality-scoring-and-overlap` @ `9ca017ba`)
Base PR stack: `#221` (ACP-02) → `#222` (ACP-03) → `#223` (ACP-02C) → `#224` (ACP-04)

## Scope Split Note

ACP-05 is delivered in two bounded PRs to keep each diff lean and verifiable:
- **ACP-05A (this PR):** Pure TypeScript lifecycle state machine, latest-bar Developing / Near-Breakout detector, Pattern Map `status: 'developing' | 'confirmed'` wiring, and comprehensive unit tests.
- **ACP-05B (next PR):** Toolbar settings UI toggles (`Show developing`, Lifecycle filter) and `ChartCanvas.tsx` visual styling (dashed developing, solid active breakout/confirmed/retest, muted terminal target-reached/failed/expired).

## What Changed

1. **Lifecycle types (`src/features/chartPatterns/types.ts`):**
   - Added `ChartPatternLifecycleStage` (`developing`, `near-breakout`, `breakout`, `confirmed`, `retest`, `target-reached`, `failed`, `expired`) and `ChartPatternLifecycle` (`asOfDate`, `breakoutDistancePct`, `breakoutDistanceAtr`, `retestDate`, `outcomeDate`, `barsToOutcome`, `barsSinceBreakout`, `trackedTargetPrice`, `trackedStopPrice`) on `ChartPatternResultDetails`.
2. **Strictly causal lifecycle tracker (`src/features/chartPatterns/lifecycle.ts`):**
   - Tracks every confirmed breakout from `result.date` through `asOfDate` (`bars[bars.length - 1].date` or an explicit causal cutoff) without modifying historical detection timestamps or quality scores.
   - Uses conservative ambiguity tie-breaking: if a single candle spans both stop invalidation and measured target, it resolves as `failed`.
   - Tracks post-breakout retests within `<= 0.5 ATR` or `<= 1.5%` of breakout level that close back on the breakout side, and marks long-unresolved breakouts past `max(60, 2 × spanBars)` as `expired`.
3. **Latest-bar Developing & Near-Breakout detector (`src/features/chartPatterns/developingPatterns.ts`):**
   - Evaluates intact pre-breakout formations on the latest bar across Ascending/Descending/Symmetrical Triangles, Rising/Falling Wedges, Double/Triple Tops & Bottoms, Head & Shoulders / Inverse H&S, Bull/Bear Flags & Pennants, Cup & Handle / Inverted Cup & Handle, Diamonds, and Broadening Bottoms.
   - Classifies proximity as `near-breakout` (`<= 2.5%` or `<= 1.0 ATR` from trigger) vs `developing` (`<= 15%`), validates that price remains inside the invalidation boundary, and suppresses duplicates when the same scanner already fired as a confirmed breakout on the latest bar.
4. **Pattern Map live Developing status (`src/features/scanner/scannerPatternMap.ts`):**
   - Populates `status: 'developing' | 'confirmed'` and `lifecycleStage` on `ScannerPatternMapEntry` from `chartPattern.lifecycle`, unlocking the existing Pattern Map Status filter.
5. **Tests (`src/features/chartPatterns/__tests__/developingAndLifecycleACP05.test.ts`):**
   - Covers `near-breakout` vs `developing` classification, invalidation rejection, confirmed-bar deduplication, Pattern Map `developing` vs `confirmed` filtering, full `breakout -> confirmed -> retest -> target-reached` causal transitions, `failed` / same-bar ambiguity handling, and `expired` resolution.

## Deliberately Unchanged

- Zero Rust source (`src-tauri-shell/**`), `Cargo.toml`, `Cargo.lock`, `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, existing 54 detector handlers, `NS-R3` fixtures, Corporate Actions, or databases.
