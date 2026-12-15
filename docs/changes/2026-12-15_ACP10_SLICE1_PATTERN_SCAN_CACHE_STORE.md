# ACP-10 Slice 1: Persistent Pattern Scan Cache Store (15 December 2026 IST)

- **Working tree:** `.claude\worktrees\new-session-52fbd1`, on `fix/scanner-target-symbols-and-ui-polish` (base `main @ 14831ad`). Uncommitted at the time of writing, alongside the uncommitted scanner target-symbol fix and ACP-07 Batch 1.
- **Scope:** the storage and transport layer only. **No scan uses the cache yet**, so there is no behaviour change in the app. Slice 2 wires it into the scanner; slice 3 adds pattern stage-transition alerts.
- **Not touched:** `eod_data/`, `eod_adjusted/`, the core database schema (`bootstrap.rs`), `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `Cargo.toml`, `Cargo.lock`, `build-info.json`.
- **Pre-edit backup:** `backups/pre_opencode_changes_20261215_192809_acp10_slice1_scan_cache`

## Design (owner-approved 15 December 2026)

- **Storage:** a disposable sidecar SQLite file per database at `<db>\cache\pattern_scan_cache.sqlite`. Deleting it loses nothing but speed.
- **Row key:** `(basis key, ruleset hash, exchange, symbol)` with the data-state fingerprint, last bar date and the result list as JSON. An empty list is a cached "no match".
- **A hit requires all of:** the same database folder (the stored identity must equal the canonical folder path, so a copied folder starts empty), the same basis key and ruleset hash, and a current fingerprint identical to the stored one.
- **Fingerprint:** recomputed on every lookup, before any cached row is read. It hashes the existing raw fingerprint (`.eod` size and modified time per member plus SQLite row statistics). For adjusted bases it also hashes every corporate-action row, not one basis policy, so any corporate-action change invalidates the entry.
- **Invalidation is pull-based.** Bhavcopy, quote edits, manual import and corporate-action approval need no hooks; a changed symbol simply misses.
- **Fail closed:** an unreadable or corrupt cache file is recreated; an unresolved instrument has no fingerprint and is never cached; the bridge reports any transport error or malformed reply as a miss and never throws from store or clear.
- **Bounds:** 6 most recently used `(basis, ruleset)` pairs per database, 256 KiB of result JSON per symbol (larger lists are not cached and any older row is removed), 20,000 targets per call.
- **Known limit:** the raw fingerprint uses `.eod` size and modified time, not contents. An edit that preserves both would not be seen. The adjusted mirror relies on the same guarantee.

## What changed

- **New `src-tauri-shell/src/database/pattern_scan_cache.rs`:** the sidecar store and three commands, `pattern_scan_cache_lookup`, `pattern_scan_cache_store` and `pattern_scan_cache_clear`. Each takes the renderer's expected database path and is refused if a different database is active.
- **`adjusted_eod.rs`:** new `compute_scan_cache_fingerprints` (reuses the existing private fingerprint helpers) and one test. No existing function changed.
- **`database.rs`, `main.rs`:** module declaration and command registration.
- **New `src/platform/patternScanCacheBridge.ts`** (exported from `src/platform/index.ts`): `lookupPatternScanCache`, `storePatternScanCache`, `clearPatternScanCache`.

## Not done in this slice

- **Fingerprint cost is not measured.** The lookup stats one `.eod` file per member symbol and, in SQLite storage mode, runs one grouped query over `eod_prices` per call. Measuring it needs a real database through the running app; slice 2 should time it before relying on it for large universes.
- The ruleset hash is supplied by the renderer and is defined in slice 2, together with the test that pins it to the parity fixtures.

## Verification

- `rustfmt --edition 2021 --check` on `pattern_scan_cache.rs`, `adjusted_eod.rs`, `database.rs`, `main.rs` — **PASS**
- `cargo test --offline --locked --manifest-path src-tauri-shell\Cargo.toml --target-dir "E:\TA Projects\EOD Charting Platform\target" --lib <filter> -- --test-threads=1` (direct Cargo; the shared wrapper rejects a worktree root):
  - `acp10` — **PASS** (11 passed)
  - `database::adjusted_eod` — **PASS** (9 passed)
  - `ui_thread` — **PASS** (4 passed)
  - `native_scanner::` — **PASS** (170 passed)
- `npm.cmd run typecheck:renderer` — **PASS**
- `npx vitest run` (full suite) — **PASS** (333 passed | 1 skipped files; 2,519 passed | 1 skipped tests)
- `npm.cmd run build:renderer` — **PASS**
- `git diff --check` — **PASS**
