# Complete repository audit: prompt for a new chat

Prepared 3 December 2026 IST at the session closeout. Copy the text under the line into a new chat. It is read-only work; fixes need a separate approval.

---

You are running a complete, read-only audit of the EOD Charting Platform repository. Work like a senior reviewer. The owner is not a programmer: write the final summary in plain language, and keep technical detail in the findings.

## Authority and setup

- Project root: `E:\TA Projects\EOD Charting Platform`. Read `AGENTS.md` first. It overrides this prompt where they differ.
- Audit `origin/main`. Run `git fetch origin main` and `git rev-parse origin/main`, and record the SHA you audit. It is at least `e904839` plus the 3 December docs closeout PR.
- The primary checkout should be on `main` at that SHA. Its only expected local change is `src-tauri-shell/gen/build-info.json`, written by the owner's last portable build. Leave it as it is. If anything else differs, stop and report it.
- Read the current top of `HANDOFF.md` and the Running and Next phases of `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md`. Use `README.md`, `ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md`, `FILE_INVENTORY.md` and `docs/changes/` as needed. Current code is the authority.
- Off-limits: every linked worktree (`git worktree list` shows many, including `C:\Users\dharm\.codex\worktrees\*`), `stash@{0}` (Bhavcopy build-info evidence), branch `codex/bhavcopy-wip-20261129`, other agents' folders under `tmp\`, and `backups\`, `release\`, `target\`, `dist\`, `src-tauri-shell\target\`.
- Real data. Never open, read, copy or run checks against either database without the owner's explicit yes. `EOD DATABASE\` is the original database; the owner reports it corrupted after a Bhavcopy download problem, and its recovery (BHAV-RECOVERY-01B) is deferred. The owner's "New Database" is in daily use. For data-dependent checks use only existing copies under `tmp\fixtures\`, such as `tmp\fixtures\WINDOWS_IPC01_TIMING_20261203_IST\Benchmark Database`, which has a SHA-256 list in `copy-sha256.txt`.

## Hard rules

- Read-only. No source edits, commits, branches, pushes, merges, stashes, resets, checkouts, worktree changes, deletions or database writes. No release, portable or installer builds.
- Allowed: reading files, `git log`, `git show`, `git diff`, `git grep`, read-only `gh` commands, and the existing checks:
  - `npm.cmd run typecheck:renderer`
  - `npx.cmd vitest run --dir src <paths>`. Always use `--dir src`. Treat any ` tmp/` path in the log as a failure.
  - Rust only through `scripts\Invoke-EOD-SharedCargo.ps1`: `-Mode Preview`, then `-Mode Run`. One Cargo job at a time. No custom target directory.
  - `rustfmt --edition 2021 --check <files>` and `scripts\validate-change.ps1 -Profile docs`.
- Before a long run, state the command and why. Report each check as PASS, FAIL or INCOMPLETE with the real counts from the log. Any check you skip is a listed validation gap.
- Host memory is often tight. Run one heavy job at a time, and use at most three subagents.
- Working evidence goes in a new `tmp\audit-20261203\` folder. Do not write audit reports under `docs\audits\`.

## Step 1: scope approval

Before any audit work, present the areas, the depth for each, the checks you plan to run with rough times, and what you will not do. Wait for the owner's yes.

## Step 2: areas

- A. Data safety and durability: EOD1 binary store, SQLite index, recovery journal and checkpoints, Manual Import Recovery, quote-only deletion, database open, switch and delete, leases and locks.
- B. Corporate Actions: the three-action workflow (Fetch from Officials, Load & Validate, explicit Approve Ready), no automatic financial approval, backend rechecks, adjustment records, raw `.eod` immutability, chart and cache refresh.
- C. Bhavcopy ingestion on `main`: source admission, broad NSE series (`EQ`, `BE`, `BZ`, `SM`, `ST`, `SZ`), BSE identity fidelity, calendar and holiday rules, the 4-worker cap, and the durability contract (only recovery-journal `APPEND_NEWEST` may defer sync). The deferred work on `codex/bhavcopy-wip-20261129` is not shipped; you may list read-only differences, but do not audit it as released code.
- D. Chart data path: Base64, raw `EODI` and V1 history pages, the newest-page-first load (PR #156), caches and request guards, adjustments, alias and identity history, timeframe aggregation.
- E. Renderer: chart engine, drawings including the accepted Fibonacci geometry, indicators, Auto-Tile and symbol link (including the startup fix, PR #157), workspace persistence, scanners, alerts, plugins.
- F. Security: Tauri commands, capabilities and CSP, path handling (traversal, reparse points), external URL opening, network sources and TLS, plugin loading, secrets in the repository.
- G. Performance: hot paths, large histories, memory, workers, and the PERF-01 baseline.
- H. Concurrency and cancellation: database switching, stale results, background tasks.
- I. Tests and CI: coverage gaps, slow or flaky tests, skipped tests (for example the Windows-only `resolves_standard_archive_paths`), and the CI workflows.
- J. Dependencies and build: npm and Cargo lock health, duplicate crates (DEP-02D), bundle size (DEP-02E), the shared Cargo wrapper, portable packaging and build metadata.
- K. Documentation accuracy: `HANDOFF.md`, `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md`, `ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md`, `FILE_INVENTORY.md` and `README.md` against the code.
- L. Code health: dead code, duplication, oversized modules, error handling, logging.

## Known context

Do not report these as new findings unless you have new evidence. You may comment on their risk.

- Bhavcopy recovery, BSE transport (SOURCE-02, which stopped at HTTP 403 on a 1991 probe) and BOUNDARY-01 are deferred on `codex/bhavcopy-wip-20261129`.
- DEP-02C is on hold because only one `reqwest` version resolves. The PERF-02 monthly planning target is unmet.
- macOS and Linux work is on hold; draft PR #151 stays open.
- Owner backlog: a layout picker, minimizing tiles, a flexible layout, symbol link groups, zoom and scroll sync, and shared drawings. Today each tile keeps its own zoom, and drawings belong to one chart tab.
- The Windows benchmark runner prints a Node `MODULE_TYPELESS_PACKAGE_JSON` warning when it imports `src/platform/binaryEodDecoder.ts`.

## Finding format

Give each finding:

- an ID such as `AUD-A-03`
- a severity: Critical, High, Medium, Low or Info
- the area, plus file and line on the audited SHA
- evidence: a quoted line or command output
- the impact: what breaks, and for whom
- the smallest fix
- your confidence
- whether a database or desktop check is needed to confirm it

Severity guide:

| Severity | Meaning |
| --- | --- |
| Critical | Data loss or corruption, or a security hole reachable in normal use |
| High | Wrong price or financial data, a crash, or a broken core workflow |
| Medium | An edge-case bug or a meaningful risk |
| Low | Minor issue or cleanup |
| Info | Observation only |

## Deliverables

1. Final reply, in this order:
   - a plain-language summary of 5 to 10 lines
   - counts by severity and the top five risks
   - the findings table
   - check results with counts, and every validation gap
   - a fix order grouped into small pull requests
2. One ZIP in `%USERPROFILE%\Downloads`, with an IST timestamp in its name. It holds the findings as Markdown and JSON, plus the command logs. Record its SHA-256 with `Get-FileHash -Algorithm SHA256`.

Stop after delivering. Do not start fixes.
