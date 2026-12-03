# IPC-01 Windows chart history candidate

29 November 2026 IST · Branch handoff · Updated 3 December 2026: Windows Rust checks, candidate build and timing trials PASS; chart activation pending

## Chart read and older history

- Symbol selection goes through `chartInstrumentCompareController`, `loadInstrumentResult` and the Tauri adapter. The adapter calls `get_eod_data_binary` and caches the decoded result. Hydration maps every returned bar into the chart's raw series, then builds the selected timeframe and chart type.
- The PERF-01 counter reported 264 **visible** NIFTY bars. All 7,580 returned bars were available in memory. Older navigation uses the resident series, and indicators, chart transforms, workspace restoration and full-history consumers can use the earlier rows. The ordinary chart still requests complete history.
- The candidate exposes opt-in V1 pages with 1–4,096 bars per response. A page returns its bars in ascending order. Pass its `nextBefore` back as `historyPage.before` to request strictly earlier bars. A null cursor indicates exhaustion. The canonical bounded reader looks up at most the requested count plus one per related source, merges by identity and date, and retains a predecessor through adjustment and the index gap rule. Events keep the requested range and the instrument's reported last date reflects the returned page.
- The same page works over the existing Base64 command and the separately selectable raw command. The existing cache and request invalidation guards apply, with keys that include the transport, page size and cursor. Each page is an independent read. The existing chart load guards own tab and database selection checks.

## Raw wire contract

`EODI` V1 has a 24-byte header with a signature, little-endian version, 64-byte record size, count, metadata offset, metadata byte length, and records offset. UTF-8 JSON carries the instrument, price basis, events, count and optional page cursor. Each record stores its date and flags, Float64 OHLC and previous close, and signed 64-bit volume and open interest. The renderer validates layout, metadata count, flags, dates and values. It reads both integers with `getBigInt64` and rejects values outside JavaScript's safe integer range. The legacy numeric conversion remains available on the existing transport. EOD1 storage and its 64-byte records retain their existing format.

## Windows measurements

The [PERF-01 control](2026-11-29_CROSS_PLATFORM_PERF01_WINDOWS_BASELINE.md) measured a 246.08 ms median NIFTY click-to-quote and 102.08 ms median IPC request duration, with a 647,290-byte response. The original three-trial evidence hash still matches. This interaction workload includes symbol selection and chart painting.

The extended `scripts/Measure-EOD-WindowsRenderer.mjs` ran three direct full-Base64 trials on the same accepted portable and data copied from the original fixture. The harness samples one NIFTY invoke after the database controls are ready. It records request and response bytes, WebView invoke time, network duration when visible, and the process tree before and after. It decodes results and verifies page parity after the memory sample. The direct control has a different workload from the original click-to-quote run.

| Direct IPC workload | NIFTY bars | Request bytes | Response bytes | Median invoke | Median post-invoke working set / private bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Full Base64, accepted portable | 7,580 | 136 | 647,290 | 141.10 ms | 389.03 / 287.53 MiB |
| Full Base64, candidate (3 Dec) | 7,580 | 136 | 647,290 | 92.70 ms | 390.71 / 288.24 MiB |
| Bounded Base64, candidate (3 Dec) | 512 | 176 | 44,207 | 14.10 ms | 388.91 / 286.69 MiB |
| Bounded raw, candidate (3 Dec) | 512 | 176 | 33,294 | 15.80 ms | 388.59 / 276.70 MiB |

The 3 December rows used isolated candidate build `B723AE258F8FF736E5A7D9F5EABE5FE1F1EBD861F5447B9A89AFC71F70831B5D` from `b9c6bc2`, a SHA-256-verified copy of the benchmark database above, `--page-size 512` and three fresh-process trials per mode. Median network durations were 86.94, 12.11 and 13.96 ms. Both bounded modes matched full history for the newest and the older page, and the measured response bytes equal the model below. Bounded paging cut response bytes by 93.2% and median invoke by about 85% against the candidate full-Base64 run. Raw transport cut a further 24.7% of bytes, but its median invoke was 1.7 ms slower than bounded Base64, within the 13.7 to 16.0 ms trial spread. The candidate full-Base64 run is not directly comparable with the 29 November accepted-portable control run. Results are in `tmp/fixtures/WINDOWS_IPC01_TIMING_20261203_IST/results_20261203_022955/` in the primary checkout, summary SHA-256 `77A0490F56627B6A2FCB0FE29F52C1151B0CC1D36015B4B74987404F482E6EAC`. All 14,091 EOD1 files in the copy were unchanged afterwards. A first build passed an absolute `frontendDist` path, which Tauri read as a URL, so that EXE embedded no assets and is invalid.

Direct full-Base64 median network duration was 132.90 ms. Direct process-tree medians changed by +6.87 MiB working set and −6.64 MiB private bytes across the invoke. These are snapshots of a new process and its children. The modeled sizes use the NIFTY control envelope, the V1 cursor, the 64-byte records and Base64 padding or the 24-byte raw header. They estimate 93.2% fewer response bytes from the range limit, then 24.7% fewer bytes from raw transport at the same 512-bar range.

Evidence is under `tmp/fixtures/WINDOWS_IPC01_20261129_160408_IST/`. The three new native controls are in `direct-full-base64-control/results.json`, SHA-256 `6a22757fe86e649a5a7b8350873562aec7ef5770716c02f64c692d7c9e2b0aa3`. The evidence summary is `verification.json`. The accepted executable hash matched. The original and copied fixture each matched all 14,091 expected EOD1 hashes. Both SQLite integrity checks passed on the new fixture.

## Checks and acceptance

- **PASS** `npm run typecheck:renderer` and `npm test -- src/platform/__tests__/chartDataIntegrity.test.ts src/features/charts/__tests__/chartRequestConsistency.test.ts` with 52 tests. Covers legacy, bounded and raw request separation, older cursor, missing paging support, invalidation races, malformed and empty payloads, previous close, OHLCV/OI and safe-integer bounds in renderer fixtures.
- **PASS** `node --check scripts/Measure-EOD-WindowsRenderer.mjs` and three direct full-Base64 control trials on the accepted portable. The default one-chart baseline remains the separately preserved control.
- **PASS** `rustfmt --edition 2021 --check --config skip_children=true src-tauri-shell/src/database/eod_data.rs src-tauri-shell/src/database.rs src-tauri-shell/src/main.rs`. **FAIL** for the recursive canonical command without `skip_children`, which reported 39 untouched files.
- **PASS** The docs validation profile, `git diff --check` and the whitespace check on the edited untracked files.
- **PASS (3 December 2026)** Exact-source Rust checks in the authorized primary checkout, detached at `b9c6bc2`: the three-file `rustfmt --edition 2021 --check --config skip_children=true`, shared Cargo `database::eod_data::` 33 passed, 0 failed, 3 ignored with both IPC-01 tests ok, `database::binary_eod::` 29 passed, and default `cargo check` with zero warnings. This resolves the 29 November wrapper refusal of the linked checkout. The added Rust tests cover canonical page stitching across an alias and Hybrid binary/SQLite boundary with raw and adjusted quotations, and raw wire encoding of signed 64-bit extremes.
- **PASS (3 December 2026)** Isolated candidate release build with zero Rust warnings and three fresh-process trials each for `--ipc-mode full-base64`, `--ipc-mode bounded-base64` and `--ipc-mode bounded-raw`; see the measurement table.
- **INCOMPLETE** Chart rollout and Windows desktop parity for paging navigation, indicator warm-up and multiwindow cancellation. The default benchmark mode retains the one-chart UI workload for a later chart-enabled candidate. Physical cold-cache, GPU presentation, VRAM and multi-chart performance remain open. macOS and Linux remain on hold.

Work is in `C:\Users\dharm\.codex\worktrees\858b\EOD Charting Platform` on `codex/windows-perf01-20261129`. The primary checkout's Bhavcopy work, dependencies, accepted portable and production database were preserved. Pre-edit backup in the linked checkout is `backups/pre_opencode_changes_20261129_160408_ipc01-windows-chart-history`.

Exact-source Windows validation is complete. Resume with owner merge review of the branch pull request, then a separate chart-activation change. The repository contains the source, benchmark runner and evidence summary. The trial JSON, database fixture and backups stay local. The handoff documentation backup is `backups/pre_opencode_changes_20261129_170510_ipc01-branch-handoff`.
