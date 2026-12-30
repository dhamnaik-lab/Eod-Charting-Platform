# Concept #1 (`Intro`) — ICT Concepts Glossary & FAQ — 30 December 2026 IST

- **Branch / worktree:** `docs/ict-intro-glossary` (`C:\Users\dharm\.gemini\antigravity\worktrees\EOD Charting Platform\implement_ict_indicators`, branched from `feat/ict-4-smt-divergence @ 85e2a80a`). Uncommitted.
- **Backup (`backups/`):** `pre_opencode_changes_20261230_164605_ict_intro_glossary`.
- **Scope:** Concept #1 (`Intro`) documentation and in-app FAQ section covering all 30 causal `ICT_*` overlays, 38 Backtester-only `ict_*` functions, 11 starter templates (7 on branch + 4 from ICT-0A), SMT zero-forward-fill behavior, and F6 daily cash-short guardrails. Zero engine or Rust changes.

## Changes
- `docs/ICT_CONCEPTS_GLOSSARY.md` (new): Complete Concept #1 overview and reference glossary mapping Concepts #1–#35 to all 30 `ICT_*` overlays, 38 `ict_*` formula signatures/outputs, 11 starter templates, and usage/safety notes (SMT `compareSymbol` / `secondarySymbol`, intraday `'unavailable'` diagnostic, PO3 `dayKey` / daily fallback, F6 guardrail).
- `src/components/FAQDialog.tsx`: Added `"ICT Indicators & Backtester"` section (4 Q&As) directly after `"Backtester"`.
- `HANDOFF.md`, `FILE_INVENTORY.md`, `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md`: Recorded `feat/ict-4-smt-divergence @ 85e2a80a` as committed and Concept #1 Intro/glossary as uncommitted on `docs/ict-intro-glossary`.

## Verification (Serial, UI/Docs Profile — No Rust Touched)
- `npx --no-install tsc --noEmit` — **PASS** (exit 0)
- `npm run build:renderer` — **PASS** (Vite built in `9.02s`, `FAQDialog-d4EPrsxL.js` emitted, exit 0)

## Notes
- `docs/changes/2026-12-30_IST_ICT_0A_STARTER_TEMPLATES.md` resides only on `feat/ict-0a-starter-templates` until merged (kept as plain text).
- No Cargo rebuild needed because zero Rust files were modified.

## Next
- Review/commit `docs/ict-intro-glossary`.
- Optional Backtester `secondarySymbol` UI input, merge of all stacked ICT branches (`feat/ict-0a-starter-templates` .. `docs/ict-intro-glossary`), and manual Windows portable rebuild / runtime acceptance.
