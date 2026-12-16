# Slice D: Startup Splash (16 December 2026 IST)

## Status

**Implemented on branch `claude/startup-splash-sd`** (cut from `origin/main @ 89f3b38`; independent of #245-#248). Owner-approved design (owner point 1 of the 16 December review: blank window at startup). Renderer only (`index.html`); no Rust or CSP change. The agent ran no tests, builds or app runs; the owner runs the chained build + typecheck + focused Vitest + commit command. Awaits the owner's rebuild for an on-screen check.

## Findings

- `index.html` had nothing inside `<div id="root">`, so the window stayed empty until the whole renderer bundle loaded and `RootApp.tsx` drew its "Starting EOD Chart" box.
- `index.html` linked Google Fonts (Inter, JetBrains Mono, Syne). The CSP allows styles and fonts only from the app (`style-src 'self' 'unsafe-inline'`, `font-src 'self' data:`), so the requests were blocked; the app uses `--font-ui` (Segoe UI…) and `--font-mono` (Cascadia Mono…), so nothing depended on them.
- The pre-paint colour knew only two backgrounds: the three light themes and Midnight for everything else.
- `public/theme-boot.js` sets `data-theme` from `localStorage` (`eod.appTheme`) before the first paint and looks correct; why a light-theme user once saw a dark blank is not determinable from the code (most likely the saved theme was not in local storage at that launch). Not changed here.

## Change

- `index.html`:
  - Static splash inside `#root`: a centred panel like RootApp's startup box ("Starting EOD Chart", "Loading the app…") with a thin indeterminate bar (still under `prefers-reduced-motion`), `role="status"`. HTML and CSS only; React's first render replaces the contents of `#root`, and RootApp's own box takes over with the same look.
  - Per-theme `--boot-*` colours (background, panel, border, text, dimmed text, accent, `color-scheme`) for all seven themes from `themePalettes.json`, with the default theme on `:root`. The page background before the renderer CSS loads uses each theme's own `--bg`.
  - Google Fonts links removed.

## Not changed

`RootApp.tsx` and its startup box, `public/theme-boot.js`, the CSP in `tauri.conf.json`, the startup order, Rust. No startup timing was added (offered if the blank lasts more than about 3 seconds).

## Tests

- New `src/features/app/__tests__/startupSplashSD.test.ts`: no Google Fonts references; splash inside `#root` with its status role; `theme-boot.js` before the styles; only the two external scripts (no inline script); every theme's boot colours and colour scheme equal `themePalettes.json`, the default theme on `:root`; the reduced-motion rule.
- Unchanged and expected to pass: `themeSystemAudit.test.ts`.

## Risks to watch

- Adding or recolouring a theme now also needs the `index.html` block (the new test fails until it matches).
- If `localStorage` lost the theme, the splash shows in the default dark theme until the profile loads, as the background did before.

## Owner check after rebuild

Start the app in a light and a dark theme: a themed "Starting EOD Chart" panel appears at once instead of an empty window, then the normal startup box and the app, with no colour flash.
