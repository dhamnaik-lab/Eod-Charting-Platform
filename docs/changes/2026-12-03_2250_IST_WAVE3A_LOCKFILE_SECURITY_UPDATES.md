# Wave 3a: Rust lock-file security updates (3 December 2026, IST)

Branch `fix/wave3a-lockfile-security-20261203` from `main` `20dab27`. Only `src-tauri-shell/Cargo.lock` changes; `Cargo.toml` and all source files are unchanged. Source: the Wave 1 `cargo audit` report (23 advisories), re-read from the PR #161 CI advisory job.

## Updates (semver-compatible)

| Crate | From | To | Advisories closed |
|---|---|---|---|
| `rustls` | 0.23.37 | 0.23.47 | RUSTSEC-2026-0285, -0346, -0348, -0349 |
| `rustls-webpki` | 0.103.13 | 0.103.17 | RUSTSEC-2026-0382 |
| `webpki-roots` | 1.0.6 | 1.0.12 | RUSTSEC-2026-0381 |
| `url` (with `form_urlencoded` 1.2.3) | 2.5.8 | 2.5.9 | RUSTSEC-2026-0592 |
| `cookie` | 0.18.1 | 0.18.3 | RUSTSEC-2026-0594 |
| `quinn-proto` | 0.11.15 | 0.11.19 | RUSTSEC-2026-0338, -0339, -0340, -0341, -0342, -0523, -0524 |
| `quinn-udp` | 0.5.14 | 0.5.16 | RUSTSEC-2026-0538 |
| `pin-project-lite` | 0.2.17 (yanked) | 0.2.19 | none (yanked version) |

The resolver also added `chacha20` 0.10.2, `cpufeatures` 0.3.1, `rand` 0.10.4, `rand_core` 0.10.1 and `rand_pcg` 0.10.3, and removed the unused `windows-sys` 0.60.2 / `windows-targets` 0.53.5 family. `url` 2.5.9 needed `cargo update -p url --precise 2.5.9`. The new crates were downloaded once with `cargo fetch --locked`; the shared Cargo wrapper keeps `--offline --locked`.

Line endings stay CRLF.

## Not changed here

- `libsqlite3-sys` 0.28.0 (RUSTSEC-2026-0459, bundled SQLite) needs `rusqlite` 0.31 to 0.43 with `libsqlite3-sys` 0.40. That is a breaking upgrade and is Wave 3b, after this PR merges.
- `zip` 0.6.6 (RUSTSEC-2026-0367, -0368, -0369, -0429, -0545, -0548): all six concern `ZipArchive::extract`, `ZipStreamReader` or AES entries. The app only opens archives in memory with `ZipArchive::new` and reads entries (`bhavcopy/parsers/zip.rs`, `database/nse_identity_imports.rs`) and writes test workbooks with `ZipWriter`. No extract, stream-reader or AES path is used, so the owner decided to keep `zip` 0.6.6 for now. Revisit if extraction is ever added.
- Unmaintained-crate warnings (`chrono`, `pin-utils`, `proc-macro-error`, `unic-*`) have no fixed release.

## Side effect

`dividend_validation_cache.rs` includes `Cargo.lock` in its code fingerprint, so the first Corporate Actions Load & Validate after the rebuild recomputes the dividend validation cache. Results are unchanged; only that first run is slower.

## Validation

| Check | Result |
|---|---|
| `cargo update` dry run, then apply | PASS |
| `cargo fetch --locked` | PASS |
| Shared Cargo `check` (Preview, then Run) | PASS |
| Shared Cargo full `test` | PASS, 1,529 passed, 0 failed, 34 ignored |

No Rust source changed, so rustfmt and Vitest are not needed. The CI advisory job on the PR re-reads `cargo audit`.

## Acceptance PASS (3 December 2026, 23:07 to 23:25 IST)

- Owner rebuild of `fb2ad36`: portable SHA-256 `7DB5E17FC38DD017FAE5CCC42A37D2DE0932B11FED71233F815422706BB57D88` (rechecked independently). The app opened normally; a 1 to 2 second blank window on the first start after the rebuild is the normal first load.
- Bhavcopy Date Range 2026-11-14..2026-12-18 on `EOD DATABASE` over the updated TLS libraries: 116,712 rows imported for 16 November to 3 December; background checkpoint finished (no pending session afterwards). 24 November failed at the sources like 10 November (probably exchange holidays not in the saved calendar); 4 to 18 December are future dates.
- PR #162 CI 8/8 PASS. The CI `cargo audit` report fell from 23 to 7 vulnerabilities (`libsqlite3-sys` 1, `zip` 6). Merged at `346d44d`.

Backup: `backups/pre_opencode_changes_20261203_225113_wave3a-lockfile-security` (4 files, SHA-256 verified).
