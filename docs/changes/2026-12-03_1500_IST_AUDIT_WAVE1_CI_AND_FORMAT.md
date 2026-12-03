# Audit Wave 1: Rust formatting, Windows CI tests and report-only checks (3 December 2026, IST)

Branch `chore/audit-wave1-ci-format-20261203` from `main` `3ec0a559837c0e6f702c727fda55f84f0d4f26a8`. [PR #159](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/159). No app behavior change.

## Context

The complete read-only repository audit of `3ec0a55` (3 December 2026) produced 108 unique findings. Its evidence ZIP is in the owner's Downloads folder (`EOD_Repository_Audit_3ec0a55_20261203_1430_IST.zip`, SHA-256 `AAC63E03C605EF20E84F472A455AC829E52EB00ECC2F043381580E2477D28164`). The owner approved a fix plan in six waves and accepted these decisions:

| Finding | Decision |
|---|---|
| AUD-C-01 worker cap | Keep the Bhavcopy binary and checkpoint worker cap at 2; correct AGENTS.md; re-benchmark on the SSD before raising it |
| AUD-C-03 activity report | Show a source failure on a saved-holiday date as Failed, with the holiday as context (Wave 6 or later) |
| AUD-D-04 scanner price basis | Add a visible "Raw prices" label first; adjusted scanning is a later design |
| AUD-B-07 revoke | Plan an in-app revoke later; until then recovery is a database backup restore |
| AUD-C-10 unknown NSE series | Keep holding unknown series, with a clear message |

## Changes

- **AUD-I-02 format only.** `rustfmt --edition 2021` on 40 files (26 under `src-tauri-shell/src/database/corporate_action_imports/`, plus `app_profile.rs`, `plugin_data.rs`, `price_store_operation_lock.rs`, `eod_binary_state.rs`, `identity_evidence_resolver.rs`, the six `official_source_*` modules, `database_deletion/tests.rs` and `eod_data/index_alias_history/tests.rs`). rustfmt wrote LF; the files were returned to CRLF without a BOM, as before. No logic change.
- **AUD-I-01.** `.github/workflows/rust-cargo-ci.yml`: the `windows-2025` native job runs `cargo test --locked`; native job timeout 45 to 75 minutes.
- **AUD-I-02.** `.github/workflows/rustfmt-ci.yml` is now "Rust Rustfmt CI": it checks `src-tauri-shell/build.rs` and every `src-tauri-shell/src/**/*.rs` file and runs for any Rust change. The stale note about `eod_data.rs` and `binary_eod.rs` is removed.
- **AUD-I-03 and AUD-F-05.** Report-only steps: `cargo clippy --locked --all-targets` in the Linux job; a new `advisories` job with `cargo audit` and `npm audit --omit=dev`. They do not block the gate.
- **AUD-I-04.** `scripts/generate-theme-tokens.mjs` writes `src/styles/theme-tokens.generated.css` only when the content changes (line endings ignored).
- **AGENTS.md.** Worker cap text now says 2 (V1.7B/V1.7C hard-disk benchmark); the rustfmt gate text covers all Rust sources.

## Correction to the audit report

AUD-I-02 counted 39 files and 2,461 hunks. One file, `corporate_action_imports/v114y_tests.rs`, was missed because an ANSI colour code preceded its `Diff in` line. The correct count was 40 files and 2,473 hunks. Wave 1 formatted all 40.

## Backups

- `backups/pre_opencode_changes_20261203_145109_audit-wave1-ci-format-v2` (45 files, SHA-256 verified against the sources).
- `backups/pre_opencode_changes_20261203_145250_audit-wave1-v114y` (`v114y_tests.rs`).
- `backups/pre_opencode_changes_20261203_145042_audit-wave1-ci-format` holds only its manifest and summary (0 files): absolute paths were passed, and the script silently skips them. `create-project-backup.ps1 -Paths` needs workspace-relative paths. Not deleted.

## Checks

| Check | Result |
|---|---|
| `rustfmt --edition 2021 --check`, all 161 tracked Rust files | PASS, 0 differences |
| `scripts/Invoke-EOD-SharedCargo.ps1` check, Preview then Run | PASS, 0 warnings, 15.40 s |
| `scripts/Invoke-EOD-SharedCargo.ps1` test, Preview then Run | PASS, 1,558 tests: 1,524 passed, 0 failed, 34 ignored (same as the audit baseline) |
| `npx.cmd vitest run --dir src src/features/app` | PASS, 9 files, 112 tests; no `tmp/` paths; theme CSS not rewritten |
| `node scripts/generate-theme-tokens.mjs` | exit 0; file not rewritten; hash unchanged |
| Full Vitest `--dir src` in 5 folder groups (after the test fixes) | PASS, 299 files, 2,292 tests: 2,291 passed, 1 skipped; no `tmp/` paths; theme CSS not rewritten |
| Shared Cargo test (after the test fixes) | PASS, 1,524 passed, 0 failed, 34 ignored |
| PR #159 GitHub checks at `f15e3b3` | PASS, all 9: Linux cargo job, Windows x64 full suite (1,558 tests: 1,524 passed, 0 failed, 34 ignored), Windows ARM64, macOS Intel and ARM64, Linux ARM64, Renderer CI, Rust Rustfmt CI, advisory report |

No database, portable, release or renderer build. The owner's local `src-tauri-shell/gen/build-info.json` change was not staged.

## Found by the new Windows CI suite and fixed

The first PR run (`b14c179`) failed the Windows x64 full suite (1,520 passed, 4 failed) and Renderer CI (1 failed). All five were test-environment problems, not product defects:

- `bhavcopy::index_fallback::tests::captured_nifty500_legacy_name_...` and `captured_daily_archive_long_names_...` pin the SHA-256 of two captured fixtures. A fresh Windows checkout converts their LF to CRLF. The new `.gitattributes` marks `src-tauri-shell/src/bhavcopy/index_fallback/fixtures/**` as `-text`. The owner's checkout already held LF, so nothing changes there.
- `database::database_deletion::tests::database_root_rejects_admission_file_and_junction` and `refuses_malformed_roots_and_intermediate_junctions` built their fixture path with `join("tmp/fixtures/db-safe-01")`. When the path has no spaces, `cmd /C mklink /J` reads `/fixtures` as a switch ("Invalid switch"). The path is now joined one component at a time. The owner's path contains spaces, so it was always quoted and passed.
- `corporateActionDividendPreparedScopeTauriBridge.test.ts` pins the SHA-256 of `evaluate_simple_cash_dividend_policy_r1`. After the format-only pass the body differs only by whitespace and trailing commas (verified by comparison), so the pin was updated to `E63F298D...0CFA`. Lesson: a Rust formatting change also needs the full Vitest run, because renderer tests read Rust source.

Backup for these files: `backups/pre_opencode_changes_20261203_151355_audit-wave1-ci-fixes`.

## Report-only results (not blocking)

- `npm audit --omit=dev`: 0 vulnerabilities.
- `cargo audit` on `src-tauri-shell/Cargo.lock` (540 crates): 23 vulnerability advisories plus 19 warnings (11 unmaintained, 6 unsound, 2 yanked). The ones on active app paths need review first: `rustls` 0.23.37 (RUSTSEC-2026-0285, -0346, -0348, -0349), `rustls-webpki` 0.103.13 (-0382), `webpki-roots` 1.0.6 (-0381), `libsqlite3-sys` 0.28.0 (-0459, bundled SQLite), `url` 2.5.8 (-0592). The others are `zip` 0.6.6 (six, extract, stream-reader and AES paths the app does not use), `quinn-proto`/`quinn-udp` (seven, QUIC), and `cookie` 0.18.1 (process fork). This replaces the "no advisory scan" status of AUD-F-05 with real data. A dependency-update PR needs owner approval because `libsqlite3-sys` needs a `rusqlite` upgrade.
- Clippy: lint warnings in the Linux log (for example unused imports and dead code behind Windows-only paths). Not reviewed yet.

## Next

After the owner merges PR #159: Wave 2 (price-file checks AUD-A-03, A-04, A-09, A-08, A-05 and Bhavcopy row checks AUD-C-02, C-11, C-14). A separate dependency-update PR for the active-path advisories above is proposed and awaits the owner's decision.
