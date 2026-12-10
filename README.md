# EOD Charting Platform

Local-first desktop charting and end-of-day market-data application with a market-agnostic standalone core (multi-exchange `.eod` storage, dynamic exchange discovery, charts, indicators, drawings, scanner, alerts) alongside integrated Indian exchange (NSE/BSE) Bhavcopy ingestion and Corporate Actions / Identity Recovery workflows. The active application uses a **React 18 / TypeScript / Vite renderer**, **Tauri 2 desktop shell**, and **Rust backend** (`src-tauri-shell/src/lib.rs` + `src/main.rs`). Sources: [package.json](package.json), [Tauri configuration](src-tauri-shell/tauri.conf.json), [Rust manifest](src-tauri-shell/Cargo.toml), [desktop entry](src-tauri-shell/src/main.rs).

## Start from a source checkout

1. Check the operating rules in [AGENTS.md](AGENTS.md), then verify that the checkout is the intended active project root. A source-only snapshot does not itself provide a runnable Windows installation.
2. Install the project-appropriate Node.js/npm, Rust toolchain, and Tauri/Windows build prerequisites. Install JavaScript dependencies using `npm ci` when dependency retrieval is permitted.
3. From the root, `npm run dev` launches the configured Tauri development workflow. `npm run dev:renderer` starts only Vite and cannot substitute for the desktop backend. See [package.json](package.json) and [src/platform/desktop.ts](src/platform/desktop.ts).
4. For focused verification after dependencies are available, use `npm run typecheck:renderer` or `npm test`, according to scope. Use `scripts/Invoke-EOD-SharedCargo.ps1` for Rust checks/tests (`BUILD-01`), and `scripts/validate-change.ps1 -Profile docs` for changed documents on Windows PowerShell/Git. Follow the shared Cargo and release-build restrictions in [AGENTS.md](AGENTS.md), rather than running indiscriminate full builds.

## What the source contains

Charting workspaces, dynamic multi-exchange instruments and identity resolution, immutable raw `.eod` binary price files (`eod_data/`) plus derived canonical adjusted `.eod` mirrors (`eod_adjusted/`) and SQLite-backed metadata, NSE/BSE Bhavcopy acquisition and imports, corporate-action preparation and explicit approval, watchlists, drawings/indicators, native Rust + TypeScript scanners, alerts, and constrained plugin support. Architecture and verification status are maintained separately; the presence of code does not certify real exchange-data completeness. See [Architecture](ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md) and [Feature status](FEATURE_STATUS_MATRIX_EOD_CHARTING_PLATFORM.md).

## Documentation map — one owner per subject

| Document | Owns |
|---|---|
| [AGENTS.md](AGENTS.md) | Binding working rules, safety constraints, and validation policy (preserved verbatim) |
| [REQUIREMENTS.md](REQUIREMENTS.md) | Explicit contractual behavior and preservation constraints |
| [ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md](ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md) | Current runtime design, interfaces, storage, and traced flows |
| [FEATURE_STATUS_MATRIX_EOD_CHARTING_PLATFORM.md](FEATURE_STATUS_MATRIX_EOD_CHARTING_PLATFORM.md) | Feature implementation evidence, test-source coverage, acceptance gaps |
| [UI/UX audit findings](FEATURE_STATUS_MATRIX_EOD_CHARTING_PLATFORM.md#uiux-audit-findings) | Finding-level implementation, validation and pending native checks |
| [Git main synchronization](docs/changes/2026-11-06_MAIN_SYNCHRONIZATION.md) | Dated sync baseline, local work preservation and rollback evidence |
| [FILE_INVENTORY.md](FILE_INVENTORY.md) | Short source navigation map |
| [PROJECT_STATE_EOD_CHARTING_PLATFORM.md](PROJECT_STATE_EOD_CHARTING_PLATFORM.md) | Dated snapshot audit baseline, findings and check results |
| [Lean core & plugin system plan](docs/plans/2026-12-08_IST_LEAN_CORE_AND_PLUGIN_SYSTEM_IMPLEMENTATION_PLAN.html) | Multi-phase refactor plan from monolith to standalone core + decoupled plugins (Phase 0 complete; Phase 1 next) |
| [Adjusted EOD store & CA-01 design](docs/plans/2026-12-07_IST_ADJUSTED_EOD_STORE_AND_CA01_DESIGN.md) | Derived `eod_adjusted/` Option A store and native adjusted scanner contract |
| [Native scanner retirement readiness](docs/plans/2026-11-21_NATIVE_SCANNER_RETIREMENT_READINESS.md) | Native/TypeScript routing, bounded Windows parity evidence and retirement gates |
| [WP-04 signal and formula parity](docs/plans/2026-11-24_WP04_SIGNAL_AND_FORMULA_PARITY.md) | Windows portable acceptance for built-in presets, bounded custom signals and Custom Formula |
| [HANDOFF.md](HANDOFF.md) | Immediate resume/checkpoint instructions |
| [Start or resume work](NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md#start-from-github-or-powershell) | Current phase, completed work and GitHub or PowerShell handoff |

**Source scope (10 December 2026, `main @ 16443c0`).** The [4 Nov 2026 ZIP audit](PROJECT_STATE_EOD_CHARTING_PLATFORM.md#snapshot-authority) is historical. `main` now includes Audit Waves 1–8 and Bounds A–D, Native Rust Scanner WP-02..WP-10 (98 built-in patterns + core + daily market + presets/custom signals/alerts, native default ON), the derived Adjusted `.eod` Store (Phases 1–3, PRs #191–#193), and **100% of Phase 0** of the [Lean Core & Plugin System plan](docs/plans/2026-12-08_IST_LEAN_CORE_AND_PLUGIN_SYSTEM_IMPLEMENTATION_PLAN.html) (P0-A core neutralization, P0-B dialog split/donor retirement/cache fix PRs #197 & #202, P0-C CLI/embedding de-bloat PR #198, and P0-D cross-layer inversions PRs #199–#201). Next planned work package: **Phase 1-A** (Core `eod_write_journal`, `crates/eod-plugin-sdk`, and `CanonicalAccess` / `main.rs` close-check decoupling).
