# Smooth UI Phase 2: UX implementation plan (21 Dec 2026, IST)

**Baseline:** `main @ 80c2e1c4`. Smooth UI Steps 1–6 and the titlebar quick theme switcher are pushed and were visually accepted by the owner in all 7 themes.

**Scope:** all 11 recommended UI/UX items, delivered in 4 phases. Each phase stops for the owner to rebuild and check it visually before the next one starts.

**Renderer only.** No Rust, Tauri command, database schema or `workspacePersistence.ts` format changes are expected. If one becomes necessary, stop and ask first.

## Guardrails (apply to every phase)

**Before editing**
- Confirm the project root with `git status --short`.
- Back up the files in scope with `scripts/create-project-backup.ps1 -ShortName <name> -Paths <paths>`. Back up new files before their first edit.

**Styling**
- Use only theme tokens (`var(--…)`); no hard-coded colours.
- Check every change in 4 dark themes, 3 light themes, and `system`.
- Keep motion inside the **single** `@media (prefers-reduced-motion)` block in `global.css`. This is locked by `reducedMotionB26.test.ts`.

**Tests and protected code**
- Honour the existing source-lock tests. Update an assertion only when the change is intentional, and say so.
- Tests run in vitest's `node` environment (no jsdom). Use `renderToStaticMarkup`, source-string assertions, and pure functions extracted from components.
- Do not touch:
  - `ScaleManager` viewport math
  - `bhavcopy.rs` URL or holiday lists
  - `DEFAULT_EXCLUDED_SERIES`
  - the Corporate Actions approve flow (it must never auto-approve)
  - Fibonacci geometry
  - the `axisWidthChange` setTimeout deferral

**Platform and settings**
- Renderer-to-desktop calls stay behind `src/platform/*`.
- Write settings by re-reading `readAppSettings` and changing only your own fields, as `applyAndPersistThemeSelection` does.

**Validation, per phase**
- Run `npm run typecheck:renderer`.
- Run `npx vitest run <touched folders>`, then `npx vitest run src/components src/styles src/features/app`.
- Do not build release or portable outputs; the owner rebuilds.

**Docs, per phase**
- Prepend an entry to `HANDOFF.md` and `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md`. Include the backup path, the checks with PASS/FAIL, and the remaining acceptance.
- Update `FILE_INVENTORY.md` and `ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md` for any new component.

**Git:** commit or push only when the owner asks, with the `Co-authored-by: Copilot App <223556219+Copilot@users.noreply.github.com>` trailer.

---

## Phase A: Consistency pass (items 4, 1, 5). Do this first.

### A1. Focus rings and keyboard navigation (item 4)
- **Audit:** `global.css` already has about 17 `:focus-visible` rules. Merge them into one token-based ring:
  - Add `--focus-ring` (based on the accent colour) to every theme in the theme module.
  - Use one shared rule: `outline: 2px solid var(--focus-ring); outline-offset: 1px`.
- **Apply it to:** the titlebar menu and theme switcher, toolbar buttons, chart tabs, sheet tabs, the tool dock, the sidebar rail, watchlist rows and dialog controls.
- **Roving tabindex with arrow keys** for:
  - chart tabs and sheet tabs (←/→)
  - the tool dock and sidebar rail (↑/↓)
  - Home/End where they make sense
- **Escape** closes popovers (the Patterns menu, the theme switcher, menus) and returns focus to the button that opened it.
- **Tests:**
  - a source lock for the single ring rule and the `--focus-ring` token in all themes
  - a pure `nextRovingIndex(current, key, count)` helper with unit tests

### A2. Command palette as the main way in (item 1)
- **Extend `CommandPalette.tsx`**, which today has `symbol` and `command` item types. It is about 1,068 lines; keep the new pieces small.
- **Add sources:**
  - indicators (from the `src/indicators/catalog.ts` catalogue)
  - drawing tools
  - themes (reuse `applyAndPersistThemeSelection`)
  - menu commands from `appMenuModel.ts`, routed through `menuCommandRouter.ts`
  - recent symbols
- **Display:** show the keyboard shortcut on the right of each row, reading from the source that `KeyboardShortcutsDialog` uses.
- **Prefix filters:** `>` commands, `@` indicators, `#` tools, `:` themes; no prefix searches everything.
- **Ranking:** put the source builders and ranking in a new `src/features/app/commandPaletteSources.ts`, as pure functions with unit tests. Rank exact, then prefix, then fuzzy matches, with a boost for recent items.
- **Shortcut:** Ctrl+K. Ctrl+Shift+P is an alias if it is free; check the existing shortcut map for conflicts.

### A3. Unified dialog style (item 5)
- **Shared shell:** create `DialogShell` (header with title, optional subtitle and close button; scrollable body; sticky footer) plus a `DialogFooter` button-order rule: secondary on the left, primary on the right, destructive kept separate. Build it on top of `FloatingWindow`; do not replace it.
- **Migrate in this order:**
  1. Settings
  2. Bhavcopy download window
  3. Corporate Actions, **visual only**: the 3-action Fetch → Load & Validate → Approve flow and the Approve confirmation must not change
  4. Quote Editor
  5. Merge Symbols
  6. Import dialogs
  7. Indicator Settings
- **Tokens:** add spacing and radius tokens (`--dialog-pad`, `--dialog-gap`, `--dialog-radius`) and make the header and footer match the Smooth UI look.
- **Tests:** `renderToStaticMarkup` snapshot-style assertions for the shell structure, plus source locks so each migrated dialog uses `DialogShell`.

**Owner acceptance:**
- Tab through the whole app; one consistent ring is visible in every theme.
- Ctrl+K finds a symbol, an indicator, a tool, a theme and a menu command.
- All migrated dialogs share the same header, footer and spacing.

---

## Phase B: Feedback (items 3, 2, 8)

### B1. Toasts and notification centre (item 3)
- **Build on what exists:** `ToastContainer.tsx` (about 116 lines) and the toast actions in `chartStore.ts` (around lines 283–322).
- **Toast model:** add `severity` (info/success/warn/error), an optional `action {label, commandId}`, a `source` (bhavcopy, corporate-actions, import, system) and a timestamp.
- **Stack:** bottom-right corner, at most 3 visible. Hovering pauses the auto-dismiss; errors stay until dismissed.
- **Notification centre:**
  - a bell button with an unread badge in the status bar
  - a popover listing the history of the last 100 notifications, kept in memory and filterable by source
- **Route results here:** Bhavcopy, Corporate Actions and Import results that today show only as status-bar text or dialogs. Keep any blocking confirmations as they are.
- **Tests:** pure reducers (add, dismiss, cap the history, unread count) and a source lock on the single toast container.

### B2. Empty and loading states (item 2)
- **`Skeleton` component:** a token-based shimmer whose animation is disabled under reduced motion (via the single block).
- **Chart pane:**
  - a skeleton while data loads
  - with no data, the message "No data for SYMBOL" plus two buttons, **Run Bhavcopy Update** and **Import data**, which open the existing windows through command IDs
- **Watchlist and Symbols sidebar:** skeleton rows while loading; for an empty list, a short hint and an **Add symbol** button.
- **Tests:** `renderToStaticMarkup` for each state, and a check that the empty-state buttons send the right command IDs.

### B3. Drawing-tool feedback (item 8)
- **Status-bar chip:** while a tool is active, show "✎ Trendline · Esc to cancel", with a snap indicator when magnet/snap is on.
- **Saved pulse:** a brief "Saved" pulse after a drawing is saved, under reduced-motion rules.
- **Do not change** drawing geometry or persistence.

**Owner acceptance:**
- Toasts and history appear for Bhavcopy, Corporate Actions and Import.
- No blank chart or list screens remain.
- The tool chip and Esc hint are visible.

---

## Phase C: Data surfaces (items 6, 7)

### C1. Watchlist upgrades (item 6)
- **Per row:**
  - a sparkline drawn as an inline SVG path from the last N closes, using the already-loaded bar cache (no new IPC in the row render path)
  - a % change bar coloured with up/down tokens
- **Density toggle:** compact or comfortable, persisted as a merged app setting.
- **Drag to reorder:** use the existing watchlist order persistence; if none exists, stop and ask first.
- **Tests:** a pure sparkline path builder, the % bar width maths and the reorder reducer.

### C2. Floating crosshair data panel (item 7)
- **What:** an optional panel showing OHLCV, change and indicator values at the cursor. It is off by default, so the legend stays the default.
- **Settings:** a toggle in Chart Settings and in the command palette.
- **Placement:** keep it away from the cursor, flip it at the pane edges, and update it with rAF throttling. Do not touch `ScaleManager` or the axis deferral.
- **Tests:** a pure placement or flip function, plus a formatter for the readout.

**Owner acceptance:**
- Sparklines and % bars look right in all themes.
- Reorder works and survives a restart.
- The panel is smooth, with no regression in the large-dataset frame rate.

---

## Phase D: Workspace (items 9, 11, 10)

### D1. Layout presets (item 9)
- **Presets:** Single, 2×1, 1×2 and 2×2 as one-click buttons (a titlebar or View menu item, plus a palette entry).
- **Reuse** `LayoutManagerDialog` / `LayoutManagerWindow` and the existing sheet/layout model.
- **Persistence:** additive only; the `workspacePersistence.ts` serialization format must not change. If the existing layout model can't express a preset, stop and ask first.

### D2. Density and UI scale (item 11)
- **Setting:** Compact / Normal / Large, applied through a root `data-ui-density` attribute. It adjusts `--ui-font-size`, `--control-h`, `--row-h` and the paddings.
- **150% DPI:** check the earlier toolbar-wrap fix at 150% DPI in every density.
- **Persistence:** a merged app setting, and also available from the palette and Settings.

### D3. Onboarding and what's new (item 10)
- **First-run checklist** (dismissible): Choose database → Update data (Bhavcopy) → Open a symbol. Track completion with app settings flags.
- **What's new popover:** opened from Help and shown once after a version change. The content is a static TS module listing Smooth UI and Phase 2 highlights. Store the last version seen in a merged setting.
- **Tests:** pure step-completion logic and version-gate logic.

**Owner acceptance:**
- Each preset switches cleanly and existing workspaces still load.
- All 3 densities × 7 themes look right.
- The checklist shows only on first run, and What's new shows only once per version.

---

## Risks and mitigations
| Risk | Mitigation |
|---|---|
| Breaking source-lock tests | Run the targeted vitest after each sub-step; update a lock only for an intentional change and note it in HANDOFF. |
| Changing workspace format by accident | D1 is additive only; check that an old saved workspace still loads. |
| Corporate Actions behaviour drift during the dialog restyle | A3 is visual only; diff-review for logic changes; existing CA tests must stay green. |
| Chart performance (C2, B2) | rAF throttle; no work in the render path; check with a large symbol. |
| Shortcut conflicts (A2) | Check the existing shortcut map first; never take over browser or OS combinations. |
