# ACP-05B2 — Lifecycle-Aware Chart Canvas Styling (Option A)

Date: 13 December 2026 (IST)
Branch: `feat/acp05b2-canvas-lifecycle-styling` (stacked on `feat/acp05b1-toolbar-developing-lifecycle` @ `2725c516`)
Base PR stack: `#221` (ACP-02) → `#222` (ACP-03) → `#223` (ACP-02C) → `#224` (ACP-04) → `#225` (ACP-05A) → `#226` (ACP-05B1)

## What Changed

1. **Lifecycle-aware overlay & Pattern Map visual styling (`src/components/ChartCanvas.tsx`):**
   - Updated `getScannerOverlayColor()`, `geometryToMultiAnchorDrawing()`, `buildScannerOverlayDrawings()`, `buildScannerPatternMapMarkerDrawings()`, and `buildScannerPatternMapGeometryDrawings()` without modifying `ChartEngine.ts`, `Renderer.ts`, or `ScaleManager.ts`:
     - **Developing / Near-Breakout (`developing`, `near-breakout`):** Crisp direction color with **dashed** trendlines (`lineWidth: 1.4`), dashed zone borders (`0.7×` fill opacity), no premature breakout arrow, and `[Developing · X.X%]` / `[Near Breakout · X.X%]` badge on the pattern label.
     - **Active Post-Breakout (`breakout`, `confirmed`, `retest`, or unspecified):** Crisp direction color with **solid** trendlines (`lineWidth: 1.5`, preserving dashed `neckline`/`midline`) and `[Breakout]` / `[Retest]` badges (keeping `confirmed`/unspecified labels clean and 100% backward-compatible).
     - **Terminal Historical (`target-reached`, `failed`, `expired`):** Muted palette (`#5a9e82` emerald for Target Reached, `#a8646a` rose for Failed, `#7f8a99` slate for Expired), thinner `1.2` strokes (dotted for `failed`/`expired`), `0.55×` zone fill opacity, and `[Target Reached]` / `[Failed]` / `[Expired]` badges so completed history recedes cleanly behind active setups.
   - Forwarded `lifecycleStage` and `breakoutDistancePct` when clicking a Pattern Map marker or rendering visible Pattern Map geometry.
2. **Tests (`src/components/__tests__/ScannerOverlayGeometry.test.ts`):**
   - Added unit coverage verifying dashed developing styling + distance badge + breakout-arrow suppression, solid active retest styling, muted Target Reached styling, and dotted muted Failed styling through both direct overlays and Pattern Map geometry rendering.

## Deliberately Unchanged

- Zero Rust changes (`src-tauri-shell/**`), `Cargo.toml`, `Cargo.lock`, `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, Corporate Actions, or databases.
