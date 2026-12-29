# TickAnvil

Formerly **EOD Chart** (EOD Charting Platform). The folder, repository, application identifier, profile folder and file formats keep their old names.

Local-first desktop charting and end-of-day market-data application focused on **NSE/BSE EOD**, with a shared Core and a standalone build (multi-exchange `.eod` storage, dynamic exchange discovery, charts, indicators, drawings, scanner, alerts, `host_api_v1` backend plugin registry, and `PluginHost` v2) alongside decoupled Indian exchange (NSE/BSE) Bhavcopy ingestion (`crates/eod-plugin-india-bhavcopy`) and Corporate Actions / Identity Recovery workflows. The active application uses a **React 18 / TypeScript / Vite renderer**, **Tauri 2 desktop shell**, and **Rust backend** (`src-tauri-shell/src/lib.rs` + `src/main.rs`). Sources: [package.json](package.json), [Tauri configuration](src-tauri-shell/tauri.conf.json), [Rust manifest](src-tauri-shell/Cargo.toml), [desktop entry](src-tauri-shell/src/main.rs).

**Official watchlists** require an available India Bhavcopy provider and a fully resolved selection. A matching source link identifies the list to refresh. If a manual list has the same name, import chooses a separate name. Live fetch errors leave the list unchanged. Sources explicitly configured for snapshots still use packaged data.

## Start from a source checkout

1. Check the operating rules in [AGENTS.md](AGENTS.md), then verify that the checkout is the intended active project root. A source-only snapshot does not itself provide a runnable Windows installation.
2. Install the project-appropriate Node.js/npm, Rust toolchain, and Tauri/Windows build prerequisites. Install JavaScript dependencies using `npm ci` when dependency retrieval is permitted.
3. From the root, `npm run dev` launches the configured Tauri development workflow. `npm run dev:renderer` starts only Vite and cannot substitute for the desktop backend. See [package.json](package.json) and [src/platform/desktop.ts](src/platform/desktop.ts).
4. For focused verification after dependencies are available, use `npm run typecheck:renderer` or `npm test`, according to scope. Use `scripts/Invoke-TickAnvil-SharedCargo.ps1` for Rust checks/tests (`BUILD-01`), `scripts/Invoke-TickAnvil-CleanDebugCache.ps1` for opt-in `target\debug` cleanup between phases, and `scripts/validate-change.ps1 -Profile docs` for changed documents on Windows PowerShell/Git. Follow the shared Cargo and release-build restrictions in [AGENTS.md](AGENTS.md), rather than running indiscriminate full builds.

## What the source contains

Charting workspaces, dynamic multi-exchange instruments and identity resolution, immutable raw `.eod` binary price files (`eod_data/`) plus derived canonical adjusted `.eod` mirrors (`eod_adjusted/`) and SQLite-backed metadata, feature-gated `eod-plugin-india-bhavcopy` (`host_api_v1`) NSE/BSE Bhavcopy acquisition and imports, corporate-action preparation and explicit approval, watchlists, drawings/indicators, native Rust + TypeScript scanners, alerts, a Rust-backed Backtester (daily and intraday same-day runs, watchlists/exchange baselines, bullish patterns, extended formulas, stopped shares, optional dividend cash, saved runs, MAE/MFE & SVG analytics curves/heatmaps, trade filter/sort, chart jump, CSV/HTML tearsheet export, and A/B run comparison), and backend/frontend plugin hosts. Architecture and verification status are maintained separately; the presence of code does not certify real exchange-data completeness. See [Architecture](ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md) and [Feature status](FEATURE_STATUS_MATRIX_EOD_CHARTING_PLATFORM.md).

### India Corporate Actions

**Corporate Actions checklist & Tracks A–D native acceptance** — Checklist duplication passed native retest on `20261212.185929`, and isolated-fixture native Windows acceptance **Tracks A, B, C, and D (all 8/8 HTML audit checks)** passed on portable `20261213.165120` (`16FDEAFF...8ACB9AE`) and lean standalone core (`B9548E08...712BED`), alongside the JOJO live disposition (`#46968 -> #16427`) and owner policy decisions (`A1` BSE shared-ISIN hold, `B1` pending dividends deferred). Direct BSE CSV transport remains unverified; production and live `EOD DATABASE` remain on hold. [Test details](HANDOFF.md).

Open the intended database and choose **Database → Corporate Actions / Identity**. **Fetch Data** collects from officials for the requested exchange and dates. Check each exchange result. **Load & Validate** considers outstanding NSE and BSE actions across all dates. A local price check can run while dividend approval eligibility remains deferred. **Show all** reveals the loaded queue. Use **Details** for evidence and **Approve Ready** to review selected or filtered actions. Check the database, every component and any older or other-exchange events before confirming. See [current acceptance limits](HANDOFF.md).

If approval stops or a reply is lost, open **Actions → Last approval**. Inspect each group of IDs and use **Check unknown IDs in history**. A saved adjustment can outlive a failed notification. Check **Approved history** and reopen the chart if needed. Never repeat approval just to refresh a chart. Run **Load & Validate** before a fresh review of pending records.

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
| [Lean core & plugin system plan](docs/plans/2026-12-08_IST_LEAN_CORE_AND_PLUGIN_SYSTEM_IMPLEMENTATION_PLAN.html) | Refactor from monolith to standalone Core and plugins. Phases 0–3 are merged. Phase 4 offline corrections, JOJO live disposition, owner policy decisions (`A1`/`B1`), and isolated-fixture Windows acceptance Tracks A–D (including lean core `--no-default-features`) passed; production sign-off remains on hold. [Handoff and acceptance gates](HANDOFF.md). |
| [Adjusted EOD store & CA-01 design](docs/plans/2026-12-07_IST_ADJUSTED_EOD_STORE_AND_CA01_DESIGN.md) | Derived `eod_adjusted/` Option A store and native adjusted scanner contract |
| [Native scanner retirement readiness](docs/plans/2026-11-21_NATIVE_SCANNER_RETIREMENT_READINESS.md) | Native/TypeScript routing, bounded Windows parity evidence and retirement gates |
| [WP-04 signal and formula parity](docs/plans/2026-11-24_WP04_SIGNAL_AND_FORMULA_PARITY.md) | Windows portable acceptance for built-in presets, bounded custom signals and Custom Formula |
| [Backtester design & build plans](docs/plans/2026-12-25_IST_BACKTESTER_PLAN.md) | Rust Backtester engine, window, chart marks (B1–B2), [remaining phases B3–B9](docs/plans/2026-12-27_IST_BACKTESTER_REMAINING_PHASES_PLAN.md), and [V2 analytics, dynamic stops, India costs, regime filters, shorting & new indicators, portfolio, validation](docs/plans/2026-12-27_IST_BACKTESTER_V2_PLAN.md) |
| [HANDOFF.md](HANDOFF.md) | Immediate resume/checkpoint instructions |
| [Start or resume work](NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md#start-from-github-or-powershell) | Current phase, completed work and GitHub or PowerShell handoff |

**Source scope (14 December 2026 IST, `main @ 93dcba6` + ACP-07 on `feat/acp07-vcp-base-retest-patterns`).** The [4 Nov 2026 ZIP audit](PROJECT_STATE_EOD_CHARTING_PLATFORM.md#snapshot-authority) is historical. `main` includes Audit Waves 1–8 and Bounds A–D, Native Rust Scanner WP-02..WP-10 (native default ON; **101 built-in patterns** on `feat/acp07-vcp-base-retest-patterns`: 57 chart patterns including VCP, Base-on-Base & Breakout-Retest + 44 candlesticks + 10 core + 5 daily market = 116 rules `<= MAX_RULES = 120`), the derived Adjusted `.eod` Store (Phases 1–3, PRs #191–#193), Phases 0–4 Lean Core & Plugin System (`eod-plugin-sdk`, `plugin_host.rs`, `crates/eod-plugin-india-bhavcopy`, `crates/eod-plugin-india-ca`, `PluginHost` v2 + `ExchangeProfile`, BUILD-01 dev-profile debug hygiene), and **Auto Chart Patterns (ACP-01 through ACP-05B2 merged on `main`; ACP-06, ACP-04C, and ACP-07 completed on retained feature branches)**.

Phase 2 merged in PR #215 (`2cbcb87`). Phase 3 began with the India Corporate Actions plugin scaffold (PR #216, `210405d`) and initial pure extraction (PR #217, `48ff95b`). The remaining resolver, ledger, schema, IPC, and renderer integration merged in PR #218 (`ac4028a`) on 12 December 2026 IST after all nine CI checks passed. Phase 4 prioritizes India Edition EOD reliability while preserving standalone builds. Intraday data through a broker plugin is a later goal, not a current feature. International reference feeds and packaging are deferred. Phase 2 and Phase 3 native Windows portable acceptance on the actual EOD database is deferred at the owner's direction. [Current status](NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md)
