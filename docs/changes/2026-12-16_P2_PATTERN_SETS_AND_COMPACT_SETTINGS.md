# P2: Named Pattern Sets and Compact Chart Patterns Settings (16 December 2026 IST)

## Status

**Implemented on branch `claude/p2-pattern-sets`** (cut from `origin/main @ 89f3b38`; independent of P4 #245 and slice B #246). Owner-approved design (owner review points 2 and 3, read as "compact toolbar settings" and "named pattern sets saved in the profile, shared with the Daily Scan"). Renderer only; no Rust change. The agent ran no tests, builds or app runs; the owner runs the chained typecheck + focused Vitest + commit command. Awaits the owner's rebuild for an on-screen check.

## Findings

- The toolbar's Chart Patterns settings dialog (in `Toolbar.tsx`) stacked every control open: four checkboxes and four selects, 8 status, 4 size and 6 drawing checkboxes, the search and buttons, and every category with all its patterns.
- The toolbar's pattern list lived only in `localStorage` (`eod-chart.toolbar-chart-patterns.ids.v1`); the Daily Scan's Patterns list offered only "All chart patterns" and the six ready-made screens (`dailyPatternSet` in the profile).
- The profile's `scannerWorkspace` is stored by Rust as free-form JSON (`app_profile.rs`), so a new field needs no Rust change.
- The Scanner window saved its in-memory workspace profile over the stored one, which would have erased sets saved from the toolbar.

## Change

- New `src/features/scanner/patternSets.ts`: `SavedPatternSet` (id `set-…`, name, chart-pattern ids, timestamps); built-in options (All chart patterns, ready-made screens); `listPatternSetOptions`, `resolvePatternSetScannerIds` (catalogue order; unknown ids ignored; null for a set that no longer exists; `chartPatternsOnly` for the toolbar), `normalizeSavedPatternSets`, `validatePatternSetName` (non-empty, at most 60 characters, not a built-in name, unique ignoring case), `createPatternSet`, `savePatternSetIds`, `renamePatternSet`, `deletePatternSet`.
- New `src/features/scanner/patternSetStore.ts`: `readSavedPatternSets`; `updateSavedPatternSets` reads the saved settings again, applies the change and writes back only `scannerWorkspace.patternSets` (nothing is written on an error).
- `src/features/scanner/scannerWorkspace.ts`: optional `patternSets` on the profile; normalized on load and present only when non-empty, so older profiles load unchanged. Version unchanged.
- `src/features/scanner/dailyScan.ts`: `normalizeDailyScanPatternSet(value, savedPatternSets)` also accepts a saved set; `resolveDailyScanSelection` takes `savedPatternSets` and reports `missingPatternSet` when a chosen saved set no longer exists (all chart patterns are used). Ready-made screens and alert scanners behave as before.
- `src/features/chartPatterns/toolbarPreferences.ts`: optional `patternSetId` (absent = Custom) and `withToolbarPatternSet`. Storage key unchanged.
- New `src/components/ToolbarChartPatternSettingsDialog.tsx` (replaces the dialog that was inside `Toolbar.tsx`; same settings, same callbacks):
  - Row 1: Mode, Sensitivity, **Pattern set** (Custom, built-in options, "My sets"), Scan Active Chart.
  - Row 2: Auto-recognize, Developing / near breakout, Avoid overlaps. History mode adds Full history, Lifecycle and Targets; they are hidden in the other modes (Lifecycle was disabled there).
  - "Status, size & drawing": folded by default; its heading counts settings that differ from the defaults.
  - "Patterns (n / N)": open when Custom, folded when a set is followed. Search, Select all, Clear, Reset defaults; Save as new set… (name field), Save to "X" (after editing a list taken from saved set X), Rename and Delete (two-step) for a followed saved set; each category is one line with its checkbox and count, unfolding to its patterns in two columns (all unfold while searching).
  - Choosing a set loads its patterns; ticking or unticking any pattern makes the list Custom.
- `src/components/Toolbar.tsx`: uses the new dialog; loads the saved sets when a set is followed or the settings open and follows settings-change notices. A followed set supplies the toolbar's patterns, written to the existing ids key so the scan path is unchanged; later edits to the set apply. **A deleted set leaves the toolbar on Custom with the patterns it last had** (the design said "its own saved list"; the toolbar keeps one list, so the last patterns are kept).
- `src/components/ScannerWindow.tsx`: the Daily Scan Patterns list adds a "My sets" group; workspace saves keep the stored `patternSets`; sets saved from the toolbar appear without reopening the window; a deleted chosen set falls back to All chart patterns with a status message.

## Not changed

Detection and scoring; P1 modes and scan plans; auto-recognize and the CP-1 one-shot; ready-made screen contents; the Run tab's scanner checklist; storage keys of existing settings; Rust.

## Tests

- New `src/features/scanner/__tests__/patternSetsP2.test.tsx`: set model (create, duplicate/built-in/empty names, rename, save, delete, normalization, resolution incl. chart-patterns-only and deleted sets); profile normalization with and without sets; `updateSavedPatternSets` writes only the sets onto the latest settings and nothing on an error; source checks for the Scanner window's save and Daily wiring; toolbar `patternSetId` handling and wiring; Daily Scan with a saved set and with a deleted one; static render of the compact dialog (first row, folded sections, History-only options, set actions) and the changed-filter count.
- Deliberate update: `toolbarModesP1.test.ts` reads `Toolbar.tsx` and the new dialog file for the Mode select and Full history ids.
- Unchanged and expected to pass: `dailyScanDS1.test.ts`, `ToolbarChartPatternChipCHIP01.test.tsx` and `ToolbarAutoChartPatternsACP03.test.tsx` (the "Scan Active Chart" button keeps its label; the dialog renders through their harness), `ScannerChartRouting.test.ts` (scan handler unchanged).

## Risks to watch

- Two windows saving the profile at nearly the same moment: the later write wins, as for workspace saves.
- The toolbar's Custom list stays in `localStorage`; only named sets are in the profile.
- Following a set rewrites the toolbar's ids key, so auto-recognize rescans when the set changes.

## Backup

`backups/pre_opencode_changes_20261216_203608_P2-pattern-sets` (in the worktree `details-dropdown-outside-click-8ace2a`).
