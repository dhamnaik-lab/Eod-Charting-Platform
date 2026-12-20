# Scrollbar, Viewport Containment, Overlay Wheel Isolation, Canvas Wheel & Keyboard Remediation (`UI-SCROLL-01`..`04`)

Date: 2026-12-21 IST  
Branch: `feat/ui-scroll-01-global-scrollbars-containment` (Draft PR `#304` off `main @ 9759f76`)  
Scope: Renderer / TypeScript / CSS only — zero Rust/Tauri backend changes; `src/styles/theme-tokens.generated.css` untouched.

## Commits

- `3ce70e3` — `feat(ui-scroll-01): global WebView2 scrollbars, flex containment, and nested scroll fix`
- `9d35dc4` — `feat(ui-scroll-01): scrollable ChartToolDock with portaled flyouts and slim horizontal Toolbar`
- `5d5712e` — `feat(ui-scroll-02a): fix MarketMovers sticky header collision and virtualize QuoteEditor table`
- `9c8c746` — `feat(ui-scroll-02b): isolate overlay/modal wheel events and anchor timeframe portal on scroll`
- `09e6869` — `feat(ui-scroll-02c): isolate legend/pane overlay wheels and contain ImportData nested scroll`
- `b9ecf50` — `feat(ui-scroll-03a): Settings scroll reset, ChartTabs scrollIntoView/wheel, CommandPalette PageUp/Down/Home/End`
- `0768d45` — `feat(ui-scroll-03b): PageUp/PageDown/Home/End keyboard parity and rAF scroll throttling`
- `d953681` — `feat(ui-scroll-04): Sidebar rail/A-Z scroll containment, passive wheel fix, rAF throttling, and PageUp/Down/Home/End`
- `daff2b9` — `test(ui-scroll-04): update sidebarListWindow source assertion for rAF row-bucket throttling`
- `f0b3df9` — `feat(ui-scroll-03): add ChartWheelInput deltaMode/trackpad normalization helper and unit tests`
- `a5ee7e5` — `feat(ui-scroll-03): wire ChartWheelInput, cursor-pivot zoom, drag-past-mouseleave, and rAF viewport emit in ChartEngine`
- `e1d9520` — `feat(ui-scroll-03): widen ChartCanvas horizontal scrollbar to 12px and rAF-coalesce scroll sync`

## Phase 1 (`UI-SCROLL-01`) — Global WebView2 Scrollbar Styling & Flex Containment

- `src/styles/global.css`: added global theme-bound `::-webkit-scrollbar` rules (`10px × 10px`, `28px` min thumb grab target, `var(--scrollbar-thumb)` / `var(--scrollbar-thumb-hover)`, transparent track/corner); scoped `scrollbar-width: thin` / `scrollbar-color` inside `@supports not selector(::-webkit-scrollbar)` so Chromium 121+ (Windows WebView2) respects `::-webkit-scrollbar` pill radius and hover tokens; fixed `.chart-native-scrollbar` missing vertical `width` rule and widened thumb border (`1px` inside `10px`); preserved `.tab-strip-scroll` hidden rules.
- `src/RootApp.tsx`: changed root shell height from `100vh` to `100%`, added explicit `minHeight: 0; minWidth: 0` on the root wrapper, outer flex row, and `<main>`, and added `overscrollBehavior: 'contain'` to `getTileGridStyle`.
- `src/components/ToolbarChartPatternSettingsDialog.tsx`: eliminated double-nested vertical scrollbars in embedded `FloatingWindow` mode (`embeddedRootStyle` `overflow: 'hidden'`, `bodyStyle` `flex: 1; minHeight: 0; alignContent: 'start'; overscrollBehavior: 'contain'`).
- `src/components/ChartToolDock.tsx`: enabled vertical scrolling on `BASE_DOCK` with `.tab-strip-scroll` for short viewports and portaled `groupToolsFlyoutStyle` to `document.body` with viewport-clamped positioning, dock-scroll/resize repositioning, `onWheel` stop-propagation, and `Escape`/outside-click dismissal.
- `src/components/Toolbar.tsx`: applied `.tab-strip-scroll`, `overflowY: 'hidden'`, `overscrollBehavior: 'contain'`, and horizontal wheel-to-`scrollLeft` translation to `toolbarControlsStyle`.

## Phase 2 (`UI-SCROLL-02`) — Table Fixes, Virtualization & Overlay Wheel Isolation

- `src/features/marketMovers/MarketMoversFullView.tsx` & `src/features/marketMovers/marketMoversStyles.ts`: separated the `TOP GAINERS` / `TOP LOSERS` / `VOLUME SURGE` header bar from the dedicated scrollable table container to eliminate sticky `top: 0` header collision, added `flex: 1; minHeight: 0; overflow: 'hidden'` containment, and added `overscrollBehavior: 'contain'; scrollbarGutter: 'stable'` on list containers.
- `src/components/QuoteEditorDialog.tsx`: virtualized the quotes table (up to 50,000 rows in `All Symbols / Date Tools`) via `getSidebarListWindow` (`30px` row height, `34px` sticky header offset) with `rAF` + row-bucket throttling, moved the sticky table header inside `quotesBodyRef` with synchronized horizontal min-width (`814px` / `722px`), updated `jumpToSelected` to compute target offsets by index, and reset scroll on fresh loads/mode/exchange changes.
- `src/components/FloatingWindow.tsx`, `src/components/ChartContextMenu.tsx`, `src/components/AutoDrawPanel.tsx`, `src/components/ChartSettingsMenu.tsx`, `src/components/ChartTimeFrameMenu.tsx`, `src/components/ChartHeader.tsx`, `src/components/ChartPriceLegendOverlay.tsx`, `src/components/ChartPaneControlsOverlay.tsx`, `src/components/ImportDataDialog.tsx`, `src/components/ImportDataFilesTable.tsx`, `src/plugins/india-bhavcopy/components/BhavcopyDownloadWindow.styles.ts`: isolated wheel propagation (`onWheel={(event) => event.stopPropagation()}`), added `overscrollBehavior: 'contain'` across modals, menus, legends, and nested tables, removed inline `scrollbarWidth: 'thin'` override in `ChartSettingsMenu.tsx`, and added capture-phase scroll re-anchoring for the portaled Time Frame dropdown in `ChartHeader.tsx`.

## Phase 3 (`UI-SCROLL-03`) — Canvas Wheel/Trackpad Normalization & 60fps Scroll Sync

- `src/engine/ChartWheelInput.ts` *(new)* & `src/engine/__tests__/ChartWheelInput.test.ts` *(new)*: added pure `normalizeWheelDeltas` (`DOM_DELTA_PIXEL`, `DOM_DELTA_LINE`, `DOM_DELTA_PAGE`) and `classifyChartWheelAction` (Y-axis scaling, corrected `Shift+Wheel` horizontal pan sign, two-finger horizontal trackpad pan, continuous proportional touchpad zoom, spike clamping) with unit tests.
- `src/engine/ChartEngine.ts`: wired `onWheel` to `classifyChartWheelAction` with cursor-pivot zoom (`anchor: 'cursor'`), kept active chart pans, drawing drags, and Y-axis scale drags alive past `mouseleave` via `window` `mousemove` + `blur` listeners, and coalesced `viewportChange` emissions to once per animation frame (`flushRenderFrame()`, with immediate synchronous flush on `mouseup` and `blur`).
- `src/components/ChartCanvas.tsx`: widened the horizontal time scrollbar from `10px` to `12px` (`minHeight: 24` bar), added bottom-bar `onWheel` stop-propagation, coalesced `nativeScrollbarRef` `onScroll` updates through `requestAnimationFrame`, and replaced the `60ms` `setTimeout` guard with exact `lastProgrammaticScrollLeftRef` (`<= 1.5px`) tolerance tracking.

## Phase 4 (`UI-SCROLL-04`) — Sidebar Fixes, Scroll Resets & Keyboard Parity

- `src/components/Sidebar.tsx` & `src/features/watchlists/__tests__/sidebarListWindow.test.ts`: replaced passive React `onWheel` on the A–Z index rail with a `{ passive: false }` native `wheel` listener, made the left rail vertically scrollable and allowed the 27 A–Z jump buttons to compress (`minHeight: 0`), `rAF` + row-bucket throttled Symbols and Watchlist scroll handlers, reset list scroll on exchange/series/lifecycle/sort/panel switches, stretched `seriesSettingsTableStyle` with a sticky header, and added `PageUp`/`PageDown`/`Home`/`End` navigation.
- `src/components/SettingsDialog.tsx`: reset `optionsPaneRef.current.scrollTop = 0` on section changes and added `overscrollBehavior: 'contain'; scrollbarGutter: 'stable'`.
- `src/components/ChartTabs.tsx`: added `scrollIntoView({ inline: 'nearest', block: 'nearest' })` on keyboard tab switching plus horizontal wheel-to-`scrollLeft` translation.
- `src/components/CommandPalette.tsx`, `src/components/IndicatorPickerDialog.tsx`, `src/features/marketMovers/MarketMoversPanel.tsx`, `src/plugins/india-ca/corporateActions/workspace/CorporateActionClassicWorkspace.tsx`: added `PageUp`/`PageDown`/`Home`/`End` keyboard parity, `overscrollBehavior: 'contain'` / wheel isolation on popovers, and `rAF` + row-bucket scroll throttling in Corporate Actions.

## Checks Run

- GitHub Actions **Renderer CI** on PR `#304` (through head `e1d9520`): **PASS** (full Vitest suite including `ChartWheelInput.test.ts` and updated `sidebarListWindow.test.ts`, `npm run typecheck:renderer`, `npm run build:renderer`).
- No Rust/Tauri files were modified.

## Remaining Acceptance

- Merge PR `#304` into `main`, fast-forward local `main`, run `scripts/validate-change.ps1 -Profile docs`, rebuild the Windows portable (`npm run tauri:portable:win`), and run a live WebView2 desktop check across dark and light themes at 100%, 125%, and 150% DPI:
  1. Theme-bound `10px` scrollbars across Sidebar, Settings, Scanner, Quote Editor, Market Movers, and Import Data (no raw light Windows scrollbars in dark themes).
  2. Canvas mouse-wheel cursor-pivot zoom, `Shift+Wheel` horizontal pan, precision trackpad horizontal swipe and smooth zoom, dragging past canvas bounds, and `12px` bottom scrollbar thumb dragging.
  3. Multi-chart tiled view wheel isolation when scrolling inside FloatingWindows, context menus, legends, and dropdowns.
  4. Short-viewport Sidebar rail / A–Z index / `ChartToolDock` scrolling with portaled tool-group flyouts.
