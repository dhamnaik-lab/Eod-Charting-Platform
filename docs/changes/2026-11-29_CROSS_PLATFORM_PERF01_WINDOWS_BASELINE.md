# PERF-01 Windows renderer baseline

29 November 2026 IST · Three comparable one-chart desktop trials PASS · Windows is active. macOS and Linux implementation are on hold.

## Reference and method

- Local branch `codex/windows-perf01-20261129` at `de80c80` with a local benchmark script and documentation. The measured application was existing standard Windows portable build `20261128.212059`, SHA-256 `BFCDFCECE84D95A0F3B384978DC2148675DBE8A27637F6D66280C7A172413EBB`. The EXE hash matched after the run.
- Windows 10 x64 build 19045, Intel Core i7-6700 (4 cores, 8 logical processors), 12 GiB RAM, NVIDIA GeForce GT 710 driver `27.21.14.5671`, 1920 × 1080 monitor at 60 Hz, WebView2 `158.0.4370.45`, Node `24.22.3`.
- One raw daily chart, identical WebView 1536 × 782 CSS pixels at DPR 1.25, chart canvas about 1282 × 653 CSS pixels. The actual-data benchmark copy contained 14,091 EOD1 files. The script verified the displayed date and close from each symbol's last binary record before ending load timing. The historical `loadedBars` field sampled the viewport counter and reported 264 visible bars. The chart received and retained all 7,580 NIFTY records. Direct painted candle counts remain unavailable. [IPC-01 route trace](2026-11-29_IPC01_WINDOWS_CHART_HISTORY_CANDIDATE.md).
- Three separate app launches with fresh application and WebView profiles. The operating system file cache was left intact. Warm RELIANCE was a second selection in the same app process after NIFTY. The click-to-ready timing waits for the expected quotation and two animation callbacks. Polling uses a 25 ms interval.
- The script uses WebView2 DevTools on localhost for the test processes and removes the session on exit. Frame intervals reflect `requestAnimationFrame` cadence. Input latency measures page event arrival to the next animation callback. These are renderer signals. GPU presentation, physical input latency and GPU process memory were unavailable. [WebView2 debugging](https://learn.microsoft.com/en-us/microsoft-edge/webview2/how-to/debug-visual-studio-code) · [DevTools Input protocol](https://chromedevtools.github.io/devtools-protocol/tot/Input/).

## Measurements

| Workload | Minimum | Median | Maximum |
| --- | ---: | ---: | ---: |
| Process launch to populated database controls | 1,543.05 ms | 1,568.85 ms | 1,984.71 ms |
| First RELIANCE selection to quote | 30.27 ms | 31.62 ms | 45.66 ms |
| First NIFTY selection to quote | 226.12 ms | 246.08 ms | 248.94 ms |
| Cached RELIANCE reselection to quote | 29.26 ms | 29.94 ms | 44.41 ms |
| Add SMA and settle chart legend | 52.53 ms | 60.03 ms | 66.11 ms |
| Save PNG click through encoded image ready | 165.17 ms | 165.65 ms | 166.62 ms |

Native PNG saves produced three verified 1603 × 815 files, 149,888 to 155,366 bytes. PNG encoding itself took 107.5 to 110.3 ms. Native file picker interaction time is outside the reported encode workload.

| NIFTY interaction | Frame interval p50 / p95 / p99 | Input to next frame p50 / p95 / p99 | Frames / inputs |
| --- | --- | --- | ---: |
| Crosshair | 16.7 / 16.8 / 16.8 ms | 0.3 / 0.4 / 1.8 ms | 336 / 132 |
| Pan | 16.7 / 16.8 / 16.8 ms | 2.2 / 3.2 / 3.7 ms | 352 / 132 |
| Zoom | 16.7 / 16.8 / 16.8 ms | 2.7 / 10.2 / 13.3 ms | 288 / 72 |

Process-tree medians were 523.5 MiB summed working sets, 395.5 MiB private bytes, and 22.05 CPU seconds through the roughly 10-second run. CPU seconds sum concurrent processes and can exceed elapsed wall time. Working-set sums can include shared pages.

| Binary IPC response | Returned bars | JSON body bytes | Base64 characters | Median request duration |
| --- | ---: | ---: | ---: | ---: |
| NSE RELIANCE | 264 | 22,993 | 22,528 | 11.56 ms |
| NSE Index NIFTY | 7,580 | 647,290 | 646,828 | 102.08 ms |

The existing portable has 28 JavaScript assets totaling 3,271,535 raw bytes and 856,069 bytes summed after per-file gzip. Two CSS assets total 47,438 raw bytes and 9,101 bytes summed after gzip. These are installed renderer assets measured with Node's existing zlib API.

## Verification and next gate

- `node --check scripts/Measure-EOD-WindowsRenderer.mjs` PASS. Three runs of the script with `--runs 3` PASS. The pilot exposed title-before-data timing. Only the final runs with expected date and close checks are reported above.
- `node scripts/Measure-EOD-WindowsRenderer.mjs --exe <verified-portable> --sha256 <portable-hash> --database <copy-under-tmp/fixtures> --output <new-directory-under-tmp/fixtures> --runs 3` reproduces the Windows benchmark using Node 24. Benchmark script SHA-256 `8A4E4AE37EE8AAE8B41A31DCB8C1E0418B8AA3B77FC63512397272128E1D3612`.
- Raw measurements and exported PNGs are under `tmp/fixtures/WINDOWS_PERF01_20261129_132103_IST/verified-three-trial-baseline`. `results.json` SHA-256 `833d7dfdf16fd96b39b75b0f6f3e97392e1b4c1cb8bf3a6d154d23cae37f72d7`. All 14,091 benchmark `.eod` hashes and both SQLite integrity checks passed afterward. EOD and test WebView2 processes exited. No runtime source, dependencies, database source or releases were changed.
- Pre-edit backup `backups/pre_opencode_changes_20261129_132103_windows-perf01-baseline`. Documentation profile and whitespace checks passed.
- The roadmap's provisional review trigger is a median change above 5% beyond run-to-run variation on this host. Treat the observed launch spread as noise to characterize before setting a hard threshold. Multi-chart, GPU presentation, VRAM and physical cold cache measurements remain open. The NIFTY transfer is the next Windows IPC-01 measurement target. A bounded-range candidate must preserve history navigation and exact financial parity.
