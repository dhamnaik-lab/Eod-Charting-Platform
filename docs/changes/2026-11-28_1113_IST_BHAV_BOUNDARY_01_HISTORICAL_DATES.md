# BHAV-BOUNDARY-01 — historical download dates

28 November 2026, IST

## Authority and scope

The project root is `E:\TA Projects\EOD Charting Platform`. Local HEAD, main and origin/main resolved to `42b48f078d1c39d9e5e7ac291d6d9f3086bf5ac1`. The working candidate includes the existing RECOVERY-01B and BHAV-SOURCE-02 changes. Their closeout status and the accepted portable remain separately owned.

Reviewed the current handoff and phase tracker, Bhavcopy calendar and planner, source adapters, shared retry planner, NSE index fallback admission and date controls. The reference dates used for automatic history planning are NSE Equity **1994-11-03**, BSE Equity **1875-07-09**, NSE Index **1990-07-03**, and BSE Index **1986-01-02**.

## Download and source policy

- Date Range accepts earlier past dates. The renderer and backend enforce the future-date ceiling. The historical reference no longer participates in automatic retries, which retain the existing 90-day lookback, limit and cooldown.
- Automatic BSE Equity planning retains its prior source horizon of **1990-01-01**. This is a workload policy for periods without established electronic source coverage. Full History and a bootstrap Update report the excluded interval as unattempted and unresolved before generating jobs. A configured override can be used with Date Range to explore earlier periods.
- An explicit pre-1990 BSE Equity range gets an unverified-coverage notice and uses the two existing legacy routes that carry a four-digit year. The two-digit ZIP and newer routes remain available in their existing order for dates from the automatic horizon onward. The BSE Index archive keeps its existing date-qualified routes for explicit dates and automatic history from its new reference.
- The existing Update cutoff, calendar filtering and special sessions, NSE index discovery and per-series admission, symbol normalization, transport safeguards, browser fallback mechanism, binary storage and recovery remain in force. The standalone security-wise BSE browser collection command is outside the daily Bhavcopy planner.

## Validation and candidate

| Check | Result |
| --- | --- |
| Canonical Rustfmt on six Rust files | PASS |
| Shared Cargo focused boundary fixtures | PASS, 2 tests |
| Shared Cargo Bhavcopy regressions | PASS, 245 tests with 6 ignored |
| Shared Cargo check | PASS |
| Renderer typecheck and focused Vitest | PASS, 31 tests across 5 files |
| Isolated Vite renderer build | PASS |
| Shared Cargo release build and isolated portable staging | PASS, optimized build completed in 3m 11s |

The first renderer test run failed because its extracted handler fixture lacked the date helper. The corrected fixture passed in the final run. The first release attempt failed because the shared release build script did not emit `EOD_BUILD_INFO_FILE`. The successful retry supplied the candidate metadata path in the build process environment and verified the build number embedded in the executable. Both release attempts used the shared Cargo target and the candidate renderer path. Logs are under `tmp/fixtures/bhav-boundary-01`.

Candidate `20261128.111618-bhav-boundary-01` is at `tmp/fixtures/bhav-boundary-01/portable/EOD Chart Portable/EOD Chart.exe`. Its SHA-256 is `6F4CE1413B549365928C423CC6C829A24FCCA67444790EF9EBB1BF5669240D2E`. The accepted portable executable, default build metadata and protected recovery and transport source hashes matched before and after the work. The shared release target contains the candidate build output.

Packaged launch and live archive coverage remain unverified. No exchange requests, production database access or Git mutations occurred. The next step is an offline portable smoke test using a disposable database before any rollout decision.

The pre-edit backups are `backups/pre_opencode_changes_20261128_110726_bhav-boundary-01`, `backups/pre_opencode_changes_20261128_110855_bhav-boundary-01-range-validation` and `backups/pre_opencode_changes_20261128_111303_bhav-boundary-01-renderer-fixture`. Rollback is a scoped reversal against those baselines. The backup of the Bhavcopy planner and trackers contains the earlier candidate work.
