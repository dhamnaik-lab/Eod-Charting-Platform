# BHAV-SOURCE-02 — BSE Index transport correction

28 November 2026, 02:15 IST

## Authority and evidence

The requested root is `E:\TA Projects\EOD Charting Platform`. Its branch, local `main`, and local `origin/main` point to the audited `42b48f078d1c39d9e5e7ac291d6d9f3086bf5ac1`. The branch contains pre-existing RECOVERY-01B work. The 27 November 17:39 IST closeout remains HOLD for publication, production recovery and normal Bhavcopy Update. The accepted staged portable executable matched build `20261127.014028`, SHA-256 `67BDAAC606A0DA0FD3D44A28661586B8EE7F7A78D11D303449CE859EDA29DC17`.

Inspected AGENTS, the relevant handoff and recovery record, BSE candidate generation, HTTP transport, staging, browser fallback and response capture, and the BHAV-SOURCE-01 Python probe and seven evidence archives. The previous Full History run had 9,132 final failures, predominantly HTTP 403, as reported in the task. The earlier Python evidence has date-verified archive samples for 1991-01-02, 2010-01-04 and 2024-07-08. The 2026-11-26 daily CSV sample had URL-date-only evidence.

The pre-fix loopback capture showed two Referer fields on a single archive request. The corrected capture showed one archive-page Referer and the expected Origin, Accept, and literal DD/MM/YYYY query. The prior direct route also retried HTTP 429 without Retry-After, let concurrent dates keep requesting a refused host, and did not share refusal state with browser fallback. The corrected live request still received HTTP 403. The cause of that live refusal and the contribution of each pre-fix defect to the earlier failure count are undetermined.

## Implementation

- The shared process-wide BSE Bhavcopy gate allows one candidate request operation in flight with a one-second quiet period after completion. Circuits apply by hostname. HTTP 401/403 without a usable Retry-After hold the host for the process session. HTTP 429 holds for at least 60 seconds and honors a longer Retry-After. HTTP 503 with a usable Retry-After also holds. Pacing waits check cancellation.
- Direct BSE requests use a single HTTP attempt per URL. The client returns redirects as source errors, keeping redirected requests inside the explicit candidate policy. The batch omits the previous unconditional BSE warm-up request. Browser fallback requires both official BSE hosts to be eligible because it needs the BSE page as well as the candidate endpoint. It reports observed refusals and Retry-After to the same gate.
- Candidate logs retain the candidate endpoint, per-request endpoint and status, elapsed time, and rejection or no-attempt reason. Query strings, credentials and fragments are omitted. Filename discovery and file retrieval each pass through the gate. An eligible alternative can still complete a date. Dates left blocked by the gate produce unresolved source errors eligible for existing retry planning. Confirmed absence still requires every candidate to report absence.
- Existing BSE candidate order and historical boundaries, NSE routes and fallback coverage, calendar rules, binary storage, recovery and corporate actions remain in their prior scope. No dependencies, live database access, Full History run, release build, package staging, commit, push or merge.

## Offline validation

| Check | Result |
| --- | --- |
| Pre-fix loopback HTTP header capture | PASS. Two Referer fields reproduced. The initial command selected a nonexistent library target and was corrected to the binary harness. |
| Focused BSE transport fixtures | PASS. Six passed, including eight concurrent workers with one 403 response and seven blocked attempts, 429 Retry-After with a successful different-host fallback, paced 404 and malformed responses with a valid fallback, redirect handling, HTTP dates and cancellation. |
| Bhavcopy regressions, including corrected header capture | PASS. 243 passed, 6 ignored. An existing recovery fixture reported that its Windows symlink subcase was unavailable due to privilege. |
| Canonical `rustfmt --edition 2021 --check` on six changed Rust files | PASS. Includes recursive module checks. |
| Shared `cargo check --offline --locked` | PASS in 28.46 seconds. |
| Documentation profile and scoped whitespace | PASS. Live documentation references, Git whitespace, and new-file whitespace checked. |

## Native source-only validation

| Date | Result |
| --- | --- |
| 1991-01-02 | HTTP 403 in 1,624 ms, no Retry-After. Probe stopped without a retry or alternate transport. Date, identity and OHLC validation were unavailable. |
| 2010-01-04 | Unattempted after refusal. |
| 2024-07-08 | Unattempted after refusal. |
| 2026-11-26 | Unattempted after refusal. |

## Closeout

**GO for review of the offline transport correction. HOLD for live acquisition, packaged acceptance and rollout.** The original portable stays in service. Packaged validation requires explicit build approval and remains pending. The correction's native Rust transport was exercised on Windows. The packaged WebView fallback and historical acquisition success remain unverified.

Rollback the task by reversing only its source and documentation changes. The pre-edit backup is `backups/pre_opencode_changes_20261128_020317_bhav-source-02`. Use the backup to preserve prior local tracker edits during rollback. The accepted portable, release binary and build metadata are covered by the preservation hashes in the evidence.

The sealed evidence ZIP is `Downloads\BHAV-SOURCE-02_Evidence_2026-11-28_0215_IST.zip`. Its SHA-256 is `0E4CB912465844BF6CCD358494E296F6A3C91CB59A76C72251543A34F5E043D7`, verified against the adjacent `.zip.sha256` file. All 29 entries matched staging under `tmp/fixtures/bhav-source-02` when the archive was sealed. The included documentation snapshot predates this checksum entry.
