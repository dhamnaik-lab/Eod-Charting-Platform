# Smooth UI Follow-Up Polish & CI Verification (`PR #310`, 21 December 2026 IST)

## Scope

Follow-up renderer-only polish stacked on `main @ 80c2e1c4` (Smooth UI Steps 1–6 + `TitleBarThemeSwitcher`, commits `7d187ac8` and `80c2e1c4`). Zero Rust, database, `.eod`, or `ChartEngine.ts` changes.

- **Branch / PR:** `fix/ui-smooth-polish-nits` — PR `#310` (code commit `682d6022`)
- **Base:** `main @ 80c2e1c4`

## Changes

1. **Count active Auto Draw in the `Patterns ▾` trigger & use contrast token (`src/components/ToolbarPatternsMenu.tsx`):**
   - Subscribes to `useUiStore((state) => state.autoDrawPreview)` and `useChartStore((state) => state.activeChartTabId)` inside `ToolbarPatternsMenu` (mirroring `src/components/AutoDrawButton.tsx` so `src/components/Toolbar.tsx` React hook-slot order remains unchanged).
   - Counts an active current-tab Auto Draw preview in the `Patterns ▾` badge count, highlight state, and tooltip (`Pattern tools (N active on chart)`), ignoring previews on inactive tabs.
   - Updated the badge text color from `var(--bg)` to `var(--accent-contrast)` to align with `src/features/app/__tests__/themeSystemAudit.test.ts` across all 7 themes.
2. **Visible label for the Pattern Settings row (`src/components/Toolbar.tsx`):**
   - Labeled the full-width settings button inside `.eod-patterns-menu-panel` as `⚙ Pattern Settings` while preserving `aria-label="Configure toolbar chart patterns"`, tooltip counts, and minimized-window restoration (`raiseOpenWindow`).
3. **Preserve active dock & rail icon color on hover (`src/styles/global.css`):**
   - Added `.eod-dock-btn[data-active="true"]:not(:disabled):hover` and `.eod-rail-btn[data-active="true"]:hover` with `color: var(--accent-text) !important;` so the global `aside button:hover { color: inherit !important; }` rule no longer flashes active dock/rail icons back to `var(--text)` on hover.
4. **Unit test coverage (`src/components/__tests__/toolbarToggleStatesB17.test.tsx`):**
   - Added SSR assertions covering active-tab vs. other-tab Auto Draw counting in `Patterns ▾`, combined active counts with `Candlestick Patterns`, and the `Pattern Settings` visible label and accessible name.

## Verification

- **GitHub Actions `Renderer CI` (run `50826678086`, commit `682d6022`):** **PASS** (`Renderer tests, typecheck, build` — also validates the full Smooth UI Steps 1–6 + `TitleBarThemeSwitcher` tree from `7d187ac8` and `80c2e1c4`).
- **Preserved constraints:** `Toolbar.tsx` hook order untouched (`AutoDrawAD2.test.tsx` and `ToolbarAutoChartPatternsACP03.test.tsx` compatible), token-only CSS, `@media (prefers-reduced-motion: reduce)` preserved.

## Remaining Acceptance

- Merge PR `#310` into `main`, fast-forward local `main`, rebuild portable `EOD Chart.exe`, and run a 7-theme visual check covering `Patterns ▾` (with Auto Draw active and `⚙ Pattern Settings`), active dock/rail hover color, and `TitleBarThemeSwitcher` persistence across restart.
