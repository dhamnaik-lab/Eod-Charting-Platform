# CROSS-02 portable hook and native CI candidate

29 November 2026 IST · Local validation PASS · Hosted native compile and tests PASS.

Independent branch `codex/cross-02-native-ci-20261129` at `de80c80fbfe007bb94f0b2969f46f72ec31a40d6`, based on `main@42b48f078d1c39d9e5e7ac291d6d9f3086bf5ac1`. [Draft PR #150](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/150) contains the hook and workflow. The PR checkout `1ad81e08e6aca48017a9f1c5319ec6bac530aa2b` has the same Git tree as the candidate. The primary checkout has separate Bhavcopy work. [PR #148](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/148) is a separate dependency candidate. CROSS-01 review is complete.

## Candidate

- `package.json` invokes `node scripts/generate-build-metadata.cjs` from `pretauri:build`. The Windows NSIS and portable commands are preserved. The package manifest's dependency declarations, npm and Cargo lockfiles, and Rust and Tauri source are identical to the base.
- `.github/workflows/rust-cargo-ci.yml` retains the Linux x64 compile and regression job. It now exercises the shared hook and reports the expected Rust host and installed GTK, WebKitGTK, and Soup versions. Its exact existing test commands and platform skip are preserved.
- The additional runner jobs use the workflow's existing checkout and Node 24 setup actions. They check the native Rust host, install the locked renderer dependencies, run the metadata hook and renderer build, run `cargo check --tests --locked`, then run `cargo test --locked native_scanner::ast::tests::ns01_validator_ -- --nocapture`. Those existing validator tests use in-memory inputs. Check and tests run in sequence on each hosted runner. Runner labels follow the [GitHub standard runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners#standard-github-hosted-runners-for-public-repositories).
- Linux ARM64 uses the current Linux job's Tauri system packages. macOS reports system and Xcode/SDK versions plus the WebKit bundle version when available. Windows reports the OS build and WebView2 Runtime version when available. Node, npm, Cargo and Rust versions are recorded. No new project dependencies, release builds, or packaging steps.

| Platform | Runner and OS | WebView or Linux library versions | Exact candidate check/test |
| --- | --- | --- | --- |
| Windows x64 | `windows-2025`, build 26100 | WebView2 `157.0.4341.60` | Check PASS, 9 tests passed |
| Windows ARM64 | `windows-11-arm`, build 26200 | WebView2 `158.0.4370.33` | Check PASS, 9 tests passed |
| macOS Intel | `macos-15-intel`, 15.7.9 | WebKit `20621.3.11.11.3`, Xcode 16.4, SDK 15.5 | Check PASS, 9 tests passed |
| macOS ARM64 | `macos-15`, 15.8.2 | WebKit `20621.3.11.11.3`, Xcode 16.4, SDK 15.5 | Check PASS, 9 tests passed |
| Linux x64 | `ubuntu-latest`, Ubuntu 26.04.1 | GTK `3.24.52`, WebKitGTK `2.52.6`, Soup `3.6.6` | Check PASS, 1,497 full-suite tests passed, 27 ignored, 1 filtered |
| Linux ARM64 | `ubuntu-24.04-arm`, Ubuntu 24.04.5 | GTK `3.24.41`, WebKitGTK `2.52.6`, Soup `3.4.4` | Check PASS, 9 tests passed |

[Native CI run #48](https://github.com/dhamnaik-lab/Eod-Charting-Platform/actions/runs/46229322748) completed successfully. Linux x64 also passed the original 149 native-scanner and 18 scanner module tests. These filtered runs overlap the full suite. The runners used Rust and Cargo `1.100.0`, Node `24.22.3`, and npm `11.19.1`, except macOS Intel, which reported Rust and Cargo `1.98.0`, Node `24.19.0`, and npm `11.17.0`.

[Renderer CI run #235](https://github.com/dhamnaik-lab/Eod-Charting-Platform/actions/runs/46229322820) passed locked install, Vitest (2,269 passed, one skipped), TypeScript, and Vite build. The hosted job results and provenance are recorded in `tmp/evidence/CROSS02_20261129_023856/hosted-ci-150.json`, SHA-256 `214E4C2B33A1E607F009A3B9F764572D5579E21793B4C183A0AC9227BAC2EF57`.

## Local evidence

- PASS `python <evidence>/verify-hook.py <evidence> <Git-Bash-path>`. On Windows 10 x64 with Node `v24.22.3` and npm `11.19.1`, staged invocations of `npm run pretauri:build` generated valid metadata through both `cmd.exe` and Git Bash. The old hook failed with `MODULE_NOT_FOUND` under Git Bash as expected. Tracked build metadata was verified by SHA-256 after the checks.
- PASS `node <evidence>/verify-workflow.cjs <evidence> <Git-Bash-path>`. Parsed the workflow with `yaml` 2.9.1 read from the existing npm cache for this check. Matrix entries, step order, preserved existing tests, and shell syntax passed. The Rust host guard accepted x64 and rejected a deliberately wrong ARM64 expectation under Git Bash and simulated GitHub PowerShell exit handling. The Windows version diagnostic reported WebView2 `158.0.4370.45` on this host. [GitHub's PowerShell exit handling](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#exit-codes-and-error-action-preference).
- PASS `git diff --exit-code -- package-lock.json src-tauri-shell/Cargo.toml src-tauri-shell/Cargo.lock src-tauri-shell/gen/build-info.json`, `git diff --check`, and `scripts/validate-change.ps1 -Profile docs`.
- Evidence `tmp/evidence/CROSS02_20261129_023856/summary.txt`, SHA-256 `1E75CFBA363AC2ADF97FEC0E1B0B5C599B2B0E504194994B4AC11612910A8785`. Pre-edit backup `backups/pre_opencode_changes_20261129_023629_cross02-native-ci`.

## Handoff

GO for CROSS-02 review. The local shared Cargo wrapper accepts only the dirty primary checkout, so the candidate's native checks ran on the hosted runners. PR #150 remains draft. Documentation updates remain in the local worktree. Results documentation backup `backups/pre_opencode_changes_20261129_105942_cross02-ci-results`. Interactive WebView behavior, database mutation safety and release packaging remain INCOMPLETE and require their own acceptance phases.
