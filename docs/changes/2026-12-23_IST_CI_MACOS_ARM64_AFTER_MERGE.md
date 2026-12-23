# CI: Apple Silicon check moved to after merge · 23 December 2026 IST

Owner-approved. Workflow and documents only.

## Cause

The `aarch64-apple-darwin` job of `Rust Compile and Test CI` was often cancelled after about 15 minutes, before any step ran. GitHub's message was "The job was not acquired by Runner of type hosted even after multiple attempts", with a notice about limited macOS arm64 capacity. On 22 and 23 December this failed runs on two branches (PR #335 and `claude/scanner-phase1-alerts`) while every other job passed.

## Change

`.github/workflows/rust-cargo-ci.yml`:

| Trigger | Jobs |
| --- | --- |
| Pull request to `main` | Linux regression, Windows x64 and arm64, Intel Mac, Linux arm64, advisory report |
| Push to `main` (same path filter) | Apple Silicon only |
| Manual run | All |

The steps, commands and time limits of each job are unchanged.

## Limits

- A problem specific to Apple Silicon now shows only after the merge.
- The run on `main` can still be cancelled when GitHub has no free runner. It then shows as failed on `main` and can be re-run.

## Checks

- The workflow parses, and its matrix expression was evaluated locally for each trigger with the results in the table.
- The push and manual triggers have not run on GitHub yet.

## Recovery

Revert the commit.
