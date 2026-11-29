# DEP-02A/B dependency verification

29 November 2026 IST · Local branch `codex/dep-02-baseline-20261129`.

Source baseline `main@42b48f078d1c39d9e5e7ac291d6d9f3086bf5ac1`, candidate `fcf49f605c09dfe6daa70505b3509b06cabbce2a`, roadmap source `8c30278237c98a81406d4477fe734873f3c41f3e`. The primary checkout at `E:\TA Projects\EOD Charting Platform` had unrelated Bhavcopy changes. Verification used the clean linked task worktree. The npm manifest, Cargo manifest, and Cargo lock are identical between the baseline and candidate.

## DEP-02A · Local verification PASS, merge HOLD

- [PR #148](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/148) was an open draft at the candidate SHA. It changes only `package-lock.json`. Owner approval is required before merge.
- Static comparison PASS. The lock root now matches `package.json`. The stale root declarations were `axios`, `unzip-stream`, and `@types/unzip-stream`. Non-root package records fell from **199 to 166** (33 removed, 16.6%). The empty-string project root is excluded. Zero additions, and the 166 retained package records, including versions, integrity and dependency edges, are identical. The evidence lists all removed paths.
- Windows local PASS on Node `v24.22.3` and npm `11.19.1`, with `npm ci --no-audit --no-fund` and `npm ls --all --json`. The lock SHA-256 before and after was `67da531967b14b497876e0e663905e0c696225978efb28eca83a1214d19ca528`. npm warned that `esbuild@0.25.12` has a postinstall script outside an allowlist. The install and tree check both exited zero.
- The initial local assertion included the root package in the expected total and failed before install. The corrected check validates the root declarations separately and passed. GitHub verified PASS for `npm ci`, `npm test`, `npm run typecheck:renderer`, and `npm run build:renderer` at this PR head. These checks were reused from [Renderer CI #233](https://github.com/dhamnaik-lab/Eod-Charting-Platform/actions/runs/46173195261/job/141066001427).

## DEP-02B · Six-target resolution PASS

Clean Windows AMD64 host (`x86_64-pc-windows-msvc`, Windows build 19045), Rust and Cargo `1.99.0`, manifest defaults including `custom-protocol`. No explicit feature overrides. `src-tauri-shell/Cargo.lock` has **540** entries, **486** distinct names and **35** names with more than one locked version. The manifest names 16 distinct direct dependencies across normal, optional, build, test, and Windows declarations. The Cargo manifest and lock hashes matched before and after capture.

| Target | Earlier display rows | Normal + build | Normal edges only | Build-edge-only additions | Dev-edge additions |
| --- | ---: | ---: | ---: | ---: | ---: |
| `x86_64-pc-windows-msvc` | 376 | 294 | 277 | 17 | 1 |
| `aarch64-pc-windows-msvc` | 379 | 296 | 278 | 18 | 1 |
| `x86_64-apple-darwin` | 383 | 298 | 278 | 20 | 3 |
| `aarch64-apple-darwin` | 383 | 298 | 278 | 20 | 3 |
| `x86_64-unknown-linux-gnu` | 521 | 390 | 365 | 25 | 1 |
| `aarch64-unknown-linux-gnu` | 521 | 390 | 365 | 25 | 1 |

For every target, `cargo tree --manifest-path src-tauri-shell/Cargo.toml --locked --target <target> --edges normal,build --prefix none --no-dedupe --format '{p}'` passed. Sort unique identities after stripping trailing ` (*)` and preserve the version and any source text. Each set matched the normalized default deduplicated display. Without normalization the duplicate markers reproduce the earlier counts exactly. Both columns include the app package. The difference is a counting correction.

The archived commands also passed with normal-only and normal/build/dev edge filters, normal/build `-d`, and normal/build/features trees and version-qualified inverses. The edge-filter columns measure reachability. Host build scripts and proc macros can share package names and versions with target dependencies, so those columns cannot establish host/target compilation-unit counts. No Rust compilation, native device execution, shipped-byte measurement, or resource profiling was performed. Those acceptance gates remain INCOMPLETE.

### Follow-on dependency gates

- DEP-02C HOLD. The lockfile lists `reqwest` 0.12.28 and Tauri-associated 0.13.2. The active normal/build graphs and dev-edge additions select only 0.12.28 on all six targets. A consolidation candidate has no demonstrated active duplicate reduction. Reopen only with a measured benefit for an explicitly selected feature profile and the transport parity evidence required by the roadmap.
- DEP-02D and DEP-02E remain open. The Linux graph contains `rfd`, `ashpd`, `zbus`, GTK and WebKitGTK. The inverse graphs are available to evaluate overlap and preserve required dialog and WebView behavior. The lockfile cleanup provides no evidence about renderer bundle bytes.

## Evidence and handoff

- Evidence directory `tmp/evidence/DEP-02AB_20261129_020456` contains `capture.py`, provenance and exact commands, npm verification, normalized package lists, feature graphs, and inverse trees. Run `python <evidence>/capture.py <existing-empty-output-directory>` from the same checkout to repeat the capture.
- Verified ZIP `C:\Users\dharm\Downloads\EOD_DEP02AB_20261129_020456_IST.zip`, SHA-256 `760C0F90CFBA48B8E537AD969F137B0C513AEC99512F1FD434A9286C39270929`.
- Pre-edit backup `backups/pre_opencode_changes_20261129_020835_dep02ab-cross01-docs`. The worktree update covers the roadmap, this evidence record, the CROSS-01 inventory, `HANDOFF.md`, and the phase tracker. No new dependencies, Cargo targets, database actions, rebuilds, or release artifacts.
- `scripts/validate-change.ps1 -Profile docs` and `git diff --check` passed. `python -m zipfile -t <evidence-zip>` passed.
- Next decision is owner review of PR #148. [CROSS-01 inventory](2026-11-29_CROSS01_PLATFORM_INVENTORY.md) can be reviewed independently.
