# ACP-04 (Phases 04A + 04B) — Dynamic Quality Scoring, 5-Tier Scale Classification, Nest-Aware Overlap Engine & Recognizer Controls

Date: 13 December 2026 (IST)
Branch: `feat/acp04-quality-scoring-and-overlap` (stacked on `feat/acp02c-decouple-scanner-lookback-history` @ `cbd11b21`)
Base PR stack: `#221` (ACP-02) → `#222` (ACP-03) → `#223` (ACP-02C)

## Problem

1. **Predetermined rule scores:** Every detector returned a static confidence constant (e.g., Rectangle `62`, Ascending Triangle `76`) regardless of actual boundary touches, trendline precision, volume dry-up/breakout expansion, prior trend alignment, or candle containment.
2. **No pattern-size controls:** Micro short-term formations and large multi-month structures could not be classified or filtered independently.
3. **Unfiltered simultaneous overlaps:** After ACP-02 removed blunt 12-bar same-family suppression, same-scale duplicates could draw on top of each other, while nested structures (e.g., a Small Bull Flag inside a Large Rising Channel) needed explicit preservation.
4. **Missing recognizer controls:** The Toolbar Chart Patterns Settings modal lacked Display Mode (`All visible` / `Latest only`), Quality Sensitivity (`Conservative` / `Balanced` / `Aggressive`), Pattern Size checkboxes, and an `Avoid overlapping drawings` toggle.

## Change

1. **Additive types (`src/features/chartPatterns/types.ts`):**
   - Added `ChartPatternScale` (`'micro' | 'small' | 'medium' | 'large' | 'major'`), `ChartPatternQualityBreakdown`, and optional `qualityScore`, `qualityBreakdown`, `patternScale`, and `patternSpanBars` on `ChartPatternResultDetails`.
2. **Strictly causal 7-factor quality scorer (`src/features/chartPatterns/qualityScoring.ts`):**
   - Computes a `0–100` structural `qualityScore` across 7 weighted components: geometry & interior containment (25%), pivot touches (15%), trendline fit (15%), volume behavior (15%, neutral `60` on zero-volume indices), prior trend alignment (10%), duration/ATR proportions (10%), and breakout confirmation (10%).
   - Enforces strict causality (`bars.slice(0, endIndex + 1)` where `date <= result.date`) so future bars never influence historical scores.
   - Replaces `result.score` on Toolbar overlays with the computed `qualityScore` while preserving original detector `confidence` in `chartPattern.confidence`.
   - Classifies every pattern into `micro` (`<=20`), `small` (`21–50`), `medium` (`51–120`), `large` (`121–250`), or `major` (`250+` bars).
3. **Nest-aware overlap engine (`src/features/chartPatterns/overlapResolution.ts`):**
   - Evaluates time Jaccard overlap (IoU), price-range overlap, shared swing pivots, and signal direction.
   - Suppresses same-scale high-overlap duplicates (retaining the higher `qualityScore` pattern) while preserving nested child-inside-parent formations (`spanRatio <= 0.45`, e.g., Small Bull Flag inside Large Rising Channel) and sequential opposite-direction turns.
4. **Persisted Recognizer Preferences & Settings UI (`src/features/chartPatterns/toolbarPreferences.ts`, `src/components/Toolbar.tsx`):**
   - Added `eod-chart.toolbar-chart-patterns.prefs.v1` persistence for Display Mode (`All visible patterns` / `Latest pattern only`), Quality Sensitivity (`Conservative 75+`, `Balanced 55+`, `Aggressive All`), Pattern Size checkboxes, and `Avoid overlapping drawings (keep nested)` plus a unified **Reset Defaults** action.
   - Caches enriched scored results in the ACP-03 LRU cache so changing display/sensitivity/scale/overlap preferences re-filters instantaneously without re-scanning.
5. **Tests:**
   - Added `src/features/chartPatterns/__tests__/qualityScoringAndOverlapACP04.test.ts` proving strict causality (zero future-data leakage), clean-vs-noisy score differentiation, zero-volume index resilience, 5-tier scale classification, nest-aware overlap preservation/suppression, and preference filtering.
   - Updated `src/components/__tests__/ScannerChartRouting.test.ts` AST harness bindings.

## Deliberately unchanged

- Zero Rust source (`src-tauri-shell/**`), `Cargo.toml`, `Cargo.lock`, `src-tauri-shell/gen/build-info.json`, `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `ChartCanvas.tsx`, detector handlers (`handlers/*`, `setups.ts`), `NS-R3` parity fixtures, Corporate Actions, or database files.
- **ACP-04C** (Rust + TypeScript `520`-bar window expansion and multi-scale ZigZag detector rewrites) remains deferred until after local Corporate Actions work merges.
