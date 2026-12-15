# ACP-10 Slice 2: Scanner Uses the Persistent Pattern Scan Cache (15 December 2026 IST)

- **Working tree:** `.claude\worktrees\new-session-52fbd1`, on `fix/scanner-target-symbols-and-ui-polish` (base `main @ 14831ad`). Uncommitted at the time of writing, alongside the scanner target-symbol fix, ACP-07 Batch 1 and ACP-10 slice 1.
- **Scope:** the default Scanner run (`handleRun`) now reuses cached results for unchanged symbols and scans only the rest. Renderer only; no Rust change in this slice.
- **Not touched:** `eod_data/`, `eod_adjusted/`, the core database schema, `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `ChartCanvas.tsx`, `Cargo.toml`, `Cargo.lock`, `build-info.json`. The alert scan and the Custom Formula run are unchanged.
- **Pre-edit backups:**
  - `backups/pre_opencode_changes_20261215_200408_acp10_slice2_scan_cache_wiring`
  - `backups/pre_opencode_changes_20261215_200953_acp10_slice2_db_binding_test`

## Behaviour

1. After the universe is resolved and **before any bars are read**, the run asks the cache for each target's current fingerprint and any still-valid result list.
2. Hits are shown immediately. Only misses go to the native or TypeScript scan and to chart-pattern enrichment.
3. The final, enriched results of the scanned symbols are stored under the fingerprint captured in step 1, then merged with the reused results in the scanner's usual order.
4. If every symbol is unchanged, nothing is scanned and the status reads "All N symbols unchanged since the last scan".
5. The status line reports `Scan cache: X symbols reused, Y rescanned (check Z ms)`, or why the cache was not used.

A **Scan cache** cell on the Run tab has a "Reuse unchanged symbols" checkbox (on by default, not persisted) and a "Clear scan cache" button.

## When the cache is bypassed

- A To Date is set.
- The selection includes anything other than the built-in chart patterns, candlestick patterns and the 10 core OHLCV scanners (so: custom formulas, custom signals, signal presets, plugin scanners and the 5 daily-market scanners).
- **Any alert rule is enabled.** Alert rules are evaluated inside the scan for every target, so reusing results would risk a missed or duplicated alert.
- The universe contains duplicate symbols, or the cache is unavailable.

## Ruleset hash

SHA-256 of: `PATTERN_SCAN_RULESET_VERSION`, the native contract version, the sorted scanner ids, the sorted chart-pattern ids, include-developing, lookback, evaluate-history and whether the native backend was requested. The price basis and the database are separate parts of the key.

`PATTERN_SCAN_RULESET_VERSION` (currently `1`) must be bumped whenever detection, developing-stage detection, quality scoring or lifecycle evaluation changes what a scan returns for the same bars. `patternScanCacheACP10.test.ts` pins it to a hash of eight parity fixture files, so a change to those fixtures fails the test until the version is bumped. **Developing-stage detection, quality scoring and lifecycle code are not covered by those fixtures**, so a change there still needs a manual bump.

## What is never stored

- A cancelled run, or one whose database changed.
- A symbol named in an error line.
- Anything at all, if an error line names no scanned symbol, if the native backend reports failed targets, or if a result's symbol is not one of the scanned targets (for example a renamed instrument).
- A symbol with no fingerprint.

## What changed

- **New `src/features/scanner/patternScanCache.ts`:** eligibility, basis key, ruleset hash, hit/miss planning, store and merge.
- **`src/components/ScannerWindow.tsx`:** cache check, miss-only scan targets, store and merge, status text, the Scan cache cell and the clear handler.
- **`scanDatabaseBinding.test.ts`:** the count of calls bound to the scan's database path is now 4 (the cache check is the fourth).

## Known limitations

- **Users with any enabled alert rule get no benefit yet.** Lifting this safely belongs with slice 3, which reworks alert evaluation.
- **Not verified in the running app.** Coverage is unit tests against an in-memory stand-in for the Rust store plus a source-contract test; the real end-to-end path and the fingerprint cost on a large universe need a portable rebuild. The status line now shows the cache-check time so it can be read off a real run.
- Cached results keep the `generatedAt` of the scan that produced them.
- The first scan after this ships is a full scan; so is the first scan after any ruleset version bump.

## Verification

- `npm.cmd run typecheck:renderer` — **PASS**
- `npx vitest run` (full suite) — **PASS** (334 passed | 1 skipped files; 2,532 passed | 1 skipped tests), including 13 new tests in `patternScanCacheACP10.test.ts`
- `npm.cmd run build:renderer` — **PASS**
- `git diff --check` — **PASS**
- No Rust source changed in this slice; the slice 1 Rust results stand.
