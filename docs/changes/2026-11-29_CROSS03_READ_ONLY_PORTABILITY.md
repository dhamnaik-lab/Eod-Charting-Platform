# CROSS-03 read-only database portability

29 November 2026 IST · Windows desktop reads and hosted macOS read-only round trips PASS · Linux deferred.

## CROSS-02 merge review

Reviewed the complete two-file diff of [draft PR #150](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/150). Its head is `de80c80fbfe007bb94f0b2969f46f72ec31a40d6` and the current remote base is `42b48f078d1c39d9e5e7ac291d6d9f3086bf5ac1`. The shared metadata hook uses a portable path, the Windows packaging commands and original Linux x64 test steps are preserved, and the extra jobs enforce the native Rust host. Source whitespace, Renderer CI, and the six native compile/test jobs passed. No merge-blocking finding. GO for the owner merge decision. [CROSS-02 results](2026-11-29_CROSS02_NATIVE_CI.md).

## Windows baseline and transferable fixture

Used the Windows-generated synthetic `packaged-fixture` from the retained `bhav-recovery-01b-restart` tests. The fixture manifest names it `Synthetic native fixture`. Copied five allowlisted files into `tmp/fixtures/CROSS03_20261129_113808_IST/Portable Fixture`. The manifest, two EOD1 files, and two SQLite files matched source SHA-256 values before and after staging. No source SQLite sidecars or linked files were present. Recovery records and staging directories were excluded. The synthetic source and production databases were left untouched.

| Check | Windows result |
| --- | --- |
| Fixture inventory and SHA-256 before and after read | PASS, five identical files and no extra files or SQLite sidecars |
| EOD1 format and eight quotations | PASS, two 128-byte headers, 64-byte records, price scale 10,000, matching ordered raw OHLC, previous-close, flags, volume, and open interest |
| EOD1 versus index metadata | PASS, both verified index rows match relative path, record count, scale, date bounds, and length |
| SQLite integrity and foreign keys | PASS, both `integrity_check` results `ok`, zero violations. `mode=ro&immutable=1` and `query_only=1` were used on the closed copy. |
| ZIP integrity and re-extracted Windows fixture | PASS, all results reproduced from a path with spaces and Unicode |

The market SQLite file holds synthetic settings and download metadata. The eight financial records come from the binary files. The verifier checks exact stored integers and records, independently of display rounding or renderer conversions. It does not use the archived filesystem timestamp as a portable signature.

- Windows AMD64 `10.0.19045`, Python `3.14.8`, SQLite `3.50.4`. Exact inputs and JSON output are under `tmp/fixtures/CROSS03_20261129_113808_IST`. `python verify-cross03.py` and `python -m zipfile -t <archive>` passed.
- Transfer archive `C:\Users\dharm\Downloads\EOD_CROSS03_Read_Only_Fixture_20261129_113808_IST.zip`, SHA-256 `1208711D10B5CDFBFD868A4814782485312CAF23CE15A87C5CC79B36F96E46F9`. It contains the fixture, the standard-library Python verifier and `golden.json`. Run `python3 verify-cross03.py` from the extracted directory on macOS and Linux and retain the JSON from each host. Return the fixture to Windows and match the same hashes.
- Pre-edit documentation backup `backups/pre_opencode_changes_20261129_114013_cross03-read-only-fixture`. Documentation and whitespace validation passed. No runtime or dependency changes.

## Windows desktop database opening and chart read PASS

Used the existing standard portable build `20261128.212059` on the normal Windows x64 desktop in session 1. Its executable SHA-256 matched the recorded owner rebuild, `BFCDFCECE84D95A0F3B384978DC2148675DBE8A27637F6D66280C7A172413EBB`. The app's regular open path prepares the SQLite schema and enables WAL. The test therefore used a consistent copy of the actual `New Database` data, with an isolated app profile and WebView2 user-data folder. No release was rebuilt or restaged.

The source had zero recovery sessions. The source SQLite main and WAL were captured using read handles excluding other writers and file replacement. SQLite's backup API materialized the desktop copy from that captured pair. The copy contained 14,091 catalog instruments, 14,091 index rows and 14,091 binary quotation files. The desktop app opened the copy through **Database → Open Database**, and the isolated registry confirmed the selected path.

| Daily raw chart | Latest bar | Open | High | Low | Close | Volume shown | Initial bars |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `NSE:RELIANCE` | 27 Nov 2026 | 1,393.80 | 1,398.00 | 1,373.10 | 1,382.60 | 1.22 Cr | 264 of 264 stored |
| `NSE_INDEX:NIFTY` | 27 Nov 2026 | 25,839.25 | 25,909.15 | 25,565.90 | 25,607.20 | 31.65 Cr | 264 of 7,580 stored |

Windows accessibility evidence captured the chart legends. The displayed OHLC and rounded volume matched the binary records. After the app closed, all 14,091 EOD file names and hashes matched in the original and tested copy. The original SQLite main, WAL and binary-state database and manifest hashes matched the preflight. Both tested-copy SQLite integrity checks returned `ok`. The app and its test WebView2 processes were closed.

Evidence `tmp/fixtures/CROSS03_WindowsDesktop_20261129_121929_IST/desktop-verified-result.json`, with the raw UI evidence and checked paths in the same directory. Documentation backup `backups/pre_opencode_changes_20261129_122553_cross03-windows-desktop-acceptance`. Scope covers database opening and the two daily raw chart reads on Windows x64.

## Windows filesystem and recovery checks

The existing portable `20261128.212059` refused **Open Database** through an NTFS junction to a disposable database while a file handle denied sharing. It also refused after a temporary ACL denied SQLite reads. In each case the active registry, SQLite and WAL hashes stayed unchanged. The fixture ACL was restored, the same alias opened after access was restored, and `PRAGMA integrity_check` returned `ok` with 14,091 catalog instruments. The portable and its WebView2 processes exited. The original database and accepted release package were outside the test write scope.

| Windows debug harness filter | Result |
| --- | --- |
| `database::database_use::canonical_access::` | 2 passed, including SQLite WAL-alias fencing |
| `database::connection_registry::` | 11 passed, including shared SQLite identity, hardlink alias refusal, and pinned registry behavior |
| `database::database_deletion::tests::` | 11 passed, including NTFS junctions, symlink refusal, pinned traversal, contention, and interrupted markers |
| `database::binary_eod::tests::` | 29 passed, including binary replacement and sync behavior |
| `bhavcopy_recovery::` | 29 passed, including child-process interruption, restart, SQLite contention, WAL-aware rollback, replay and verification |

- The shared Cargo wrapper ran the groups with `-Mode Preview` then `-Mode Run -CargoAction test -CargoArguments @('<filter>','--','--test-threads=1')`, adding `--nocapture` for the main group sweep. The first registry filter selected zero tests. The discovered `database::connection_registry::` filter ran 11 tests directly on the same harness. The 82 passing tests count only the final nonempty groups.
- The Windows debug harness was built from the current primary checkout at `21448ea5927031446a99da59f9bb6cb965b03ebb` with pre-existing working changes. Its SHA-256 was `498FF7FE911F5DB440CDC3C6368AF0FA618450B1662EDD0939E39929280BDC49`. It provides source-level recovery evidence. The portable check establishes the lock and ACL behavior of the existing packaged build.
- Results `tmp/evidence/CROSS03_WindowsFS_20261129_122553_IST`. The portable lock result SHA-256 was `2FA70FC2FA9E17586A31153D42C9DD629B0FD1CD34E93DD7D037C465B2C6D806`. Documentation backup `backups/pre_opencode_changes_20261129_125531_cross03-windows-filesystem-tests`. No separate Cargo target or release rebuild.

## Hosted macOS read-only round trip PASS

The fixture-only draft [PR #151](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/151) at `82592d2497be82ceb22d928736f343c9e0b50e01` contains the original synthetic ZIP and its workflow. The tested PR merge checkout `caf2cb55fa9ed8cf1ce83d6f9809cae1bfb6b432` matched the candidate tree. The workflow verified the original Windows ZIP SHA-256 and used the verifier shipped in that ZIP. [Hosted fixture run](https://github.com/dhamnaik-lab/Eod-Charting-Platform/actions/runs/46238600152).

| Host | Toolchain | Read-only result | Windows return |
| --- | --- | --- | --- |
| `macos-15-intel`, macOS 15.7.9, x86_64 | Python 3.14.7, SQLite 3.53.4 | PASS, five hashes, eight quotations, both SQLite checks `ok`, zero foreign-key violations | PASS, exact file bytes and same results |
| `macos-15`, macOS 15.8.2, ARM64 | Python 3.15.2, SQLite 3.54.1 | PASS, five hashes, eight quotations, both SQLite checks `ok`, zero foreign-key violations | PASS, exact file bytes and same results |

Both runner return archives had SHA-256 `e00840dc9d41b507959918adbc8ffb2c26e215d314396c3e5f93b8bba7be499a`. The local Windows verification checked ZIP integrity, compared all returned file bytes with the original archive and reran the trusted verifier. Evidence `tmp/evidence/CROSS03_macOS_20261129_130310_IST/macos-roundtrip-results.json`, SHA-256 `1D422362CF3D02EED2F822C91EEF4D3A0B6A17CFAA7EE2EA44EAE191BBEED076`. Documentation backup `backups/pre_opencode_changes_20261129_130422_cross03-hosted-macos-fixture`.

## Remaining acceptance

CROSS-03 acceptance is now sequenced by platform. The owner has a Windows desktop and currently has no macOS or Linux host.

1. **Windows first.** The file baseline, Windows x64 desktop database and chart smoke, exact-portable lock and ACL smoke, and focused Windows source recovery tests passed. Exact-portable recovery replay, physical power-loss testing, and desktop ARM64 remain unverified.
2. **macOS second.** Hosted Intel and ARM64 compile, unit tests, and read-only fixture round trips passed. For desktop acceptance, launch a macOS `EOD Chart.app` built for the Mac, select a consistent test database folder in the app, and verify the daily raw chart date, OHLC, volume, database picker, menus, and relaunch. The `.eod` files are quotation data inside the database folder. macOS packaging and graphical acceptance are pending. [Tauri macOS app bundle documentation](https://v2.tauri.app/distribute/macos-application-bundle/).
3. **Linux deferred.** Retain the existing hosted CI results. The Linux job had passing local EOD1 tests, including date-range reads. It did not consume the Windows fixture. Exact-fixture transfer and Linux desktop acceptance can resume when Linux is prioritized.

Pending macOS and Linux evidence does not block collecting Windows evidence. Each platform's release and write-safety gates still apply. Priority-update backup `backups/pre_opencode_changes_20261129_120332_windows-first-macos-second`.

The fixture verifier reads the files directly. macOS filesystem and mutation safety require distinct evidence on macOS. [`encode_sqlite_uri_path`](../../src-tauri-shell/src/database/connection_registry.rs) rewrites every backslash to `/`, so a legitimate Unix path containing a literal backslash needs a targeted acceptance case. Whole-database deletion remains Windows-only.
