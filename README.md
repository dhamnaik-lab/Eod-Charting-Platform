# EOD Charting Platform

Local-first desktop charting and end-of-day market-data application with a market-agnostic standalone core (multi-exchange `.eod` storage, dynamic exchange discovery, charts, indicators, drawings, scanner, alerts, `host_api_v1` backend plugin registry, and `PluginHost` v2) alongside decoupled Indian exchange (NSE/BSE) Bhavcopy ingestion (`crates/eod-plugin-india-bhavcopy`) and Corporate Actions / Identity Recovery workflows. The active application uses a **React 18 / TypeScript / Vite renderer**, **Tauri 2 desktop shell**, and **Rust backend** (`src-tauri-shell/src/lib.rs` + `src/main.rs`). Sources: [package.json](package.json), [Tauri configuration](src-tauri-shell/tauri.conf.json), [Rust manifest](src-tauri-shell/Cargo.toml), [desktop entry](src-tauri-shell/src/main.rs).

## Start from a source checkout

1. Check the operating rules in [AGENTS.md](AGENTS.md), then verify that the checkout is the intended active project root. A source-only snapshot does not itself provide a runnable Windows installation.
2. Install the project-appropriate Node.js/npm, Rust toolchain, and Tauri/Windows build prerequisites. Install JavaScript dependencies using `npm ci` when dependency retrieval is permitted.
3. From the root, `npm run dev` launches the configured Tauri development workflow. `npm run dev:renderer` starts only Vite and cannot substitute for the desktop backend. See [package.json](package.json) and [src/platform/desktop.ts](src/platform/desktop.ts).
4. For focused verification after dependencies are available, use `npm run typecheck:renderer` or `npm test`, according to scope. Use `scripts/Invoke-EOD-SharedCargo.ps1` for Rust checks/tests (`BUILD-01`), `scripts/Invoke-EOD-CleanDebugCache.ps1` for opt-in `target\debug` cleanup between phases, and `scripts/validate-change.ps1 -Profile docs` for changed documents on Windows PowerShell/Git. Follow the shared Cargo and release-build restrictions in [AGENTS.md](AGENTS.md), rather than running indiscriminate full builds.

## What the source contains

Charting workspaces, dynamic multi-exchange instruments and identity resolution, immutable raw `.eod` binary price files (`eod_data/`) plus derived canonical adjusted `.eod` mirrors (`eod_adjusted/`) and SQLite-backed metadata, feature-gated `eod-plugin-india-bhavcopy` (`host_api_v1`) NSE/BSE Bhavcopy acquisition and imports, corporate-action preparation and explicit approval, watchlists, drawings/indicators, native Rust + TypeScript scanners, alerts, and backend/frontend plugin hosts. Architecture and verification status are maintained separately; the presence of code does not certify real exchange-data completeness. See [Architecture](ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md) and [Feature status](FEATURE_STATUS_MATRIX_EOD_CHARTING_PLATFORM.md).

## Documentation map — one owner per subject

| Document | Owns |
|---|---|
| [AGENTS.md](AGENTS.md) | Binding working rules, safety constraints, and validation policy |
| [REQUIREMENTS.md](REQUIREMENTS.md) | Explicit contractual behavior and preservation constraints |
| [ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md](ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md) | Current runtime design, interfaces, storage, and traced flows |
| [FEATURE_STATUS_MATRIX_EOD_CHARTING_PLATFORM.md](FEATURE_STATUS_MATRIX_EOD_CHARTING_PLATFORM.md) | Feature implementation evidence, test-source coverage, acceptance gaps |
| [UI/UX audit findings](FEATURE_STATUS_MATRIX_EOD_CHARTING_PLATFORM.md#uiux-audit-findings) | Finding-level implementation, validation and pending native checks |
| [Git main synchronization](docs/changes/2026-11-06_MAIN_SYNCHRONIZATION.md) | Dated sync baseline, local work preservation and rollback evidence |
| [FILE_INVENTORY.md](FILE_INVENTORY.md) | Short source navigation map |
| [PROJECT_STATE_EOD_CHARTING_PLATFORM.md](PROJECT_STATE_EOD_CHARTING_PLATFORM.md) | Dated snapshot audit baseline, findings and check results |
| [Lean core & plugin system plan](docs/plans/2026-12-08_IST_LEAN_CORE_AND_PLUGIN_SYSTEM_IMPLEMENTATION_PLAN.html) | Multi-phase refactor plan from monolith to standalone core + decoupled plugins (Phases 0, 1, and 2 merged. Phase 3 implementation is on the India CA feature branch) |
| [Adjusted EOD store & CA-01 design](docs/plans/2026-12-07_IST_ADJUSTED_EOD_STORE_AND_CA01_DESIGN.md) | Derived `eod_adjusted/` Option A store and native adjusted scanner contract |
| [Native scanner retirement readiness](docs/plans/2026-11-21_NATIVE_SCANNER_RETIREMENT_READINESS.md) | Native/TypeScript routing, bounded Windows parity evidence and retirement gates |
| [WP-04 signal and formula parity](docs/plans/2026-11-24_WP04_SIGNAL_AND_FORMULA_PARITY.md) | Windows portable acceptance for built-in presets, bounded custom signals and Custom Formula |
| [HANDOFF.md](HANDOFF.md) | Immediate resume/checkpoint instructions |
| [Start or resume work](NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md#start-from-github-or-powershell) | Current phase, completed work and GitHub or PowerShell handoff |

**Source scope (11 December 2026, Phase 3 branch based on `main @ 48ff95b`).** The [4 Nov 2026 ZIP audit](PROJECT_STATE_EOD_CHARTING_PLATFORM.md#snapshot-authority) is historical. `main` now includes Audit Waves 1–8 and Bounds A–D, Native Rust Scanner WP-02..WP-10 (98 built-in patterns + core + daily market + presets/custom signals/alerts, native default ON), the derived Adjusted `.eod` Store (Phases 1–3, PRs #191–#193), **100% of Phase 0** (P0-A..P0-D, PRs #197–#203), **100% of Phase 1** (P1-A..P1-D, PRs #204–#209: `eod-plugin-sdk`, `plugin_host.rs`, Core `eod_write_journal` & `batch_runtime`, generalized DB/query/pre-import/scanner contracts, unified `plugin_command` & dynamic menus, `pluginClient.ts`, and `PluginHost` v2 + `ExchangeProfile`), **100% of Phase 2-A** (P2-A1..P2-A3, PRs #210–#212: `crates/eod-plugin-india-bhavcopy`, Core delegation for NTFS deletion `managed_db_dirs`, `imports.rs` `PreImportHook`, official watchlist URL & exchange checks, and pure Bhavcopy/holiday/activity/NIFTY extraction), and **BUILD-01 dev-profile debug hygiene** (PR #213: `[profile.dev]` `line-tables-only` + third-party `debug = 0` and `scripts/Invoke-EOD-CleanDebugCache.ps1`).

Phase 2 merged in PR #215 (`2cbcb87`). Main includes the India Corporate Actions plugin scaffold (PR #216, `210405d`) and initial pure extraction (PR #217, `48ff95b`). Phase 3 implementation was completed on 12 December 2026 IST on `feat/phase3-india-ca-complete` with the remaining resolver, ledger, schema, IPC, and renderer integration. Phase 4 covers standalone Core, reference feed proof, and packaging. Phase 2 and Phase 3 Windows portable acceptance on the actual EOD database is deferred at the owner's direction. [Current status](NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md)
