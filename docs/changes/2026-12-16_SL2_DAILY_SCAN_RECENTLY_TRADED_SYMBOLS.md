# SL-2: Whole-Exchange Daily Scan Covers Recently Traded Symbols Only (16 December 2026 IST)

## Status

**Merged on `main` as `2be62bc` (PR #243, all CI checks passed; branch commit `ae26e8c`).** Before the commit the owner ran: `build:renderer` (to create the worktree's `dist`), `rustfmt --check` (one assertion reformatted to its exact diff), `cargo test --lib sl2_recently_traded` (4 passed), `cargo check`, `typecheck:renderer` and 8 Vitest files (76 passed). The agent ran nothing. Not yet seen in a rebuilt app.
Branch `feat/daily-scan-active-symbols` from `main @ 1ac79d6`. Slice C of the four approved
Scanner follow-ups. Owner decisions (16 December): a symbol is active when it has a daily bar
within the last **10 trading sessions** of its exchange; **indices stay** in the NSE
whole-exchange scan (subject to the same rule).

## Findings (owner's database, read-only)

- The 3,503 symbols of an NSE "Whole exchange" Daily Scan were **3,325 active NSE equities
  (EQ, BE, BZ, SM, ST, SZ) plus 178 NSE indices**: the NSE listing also returns
  `NSE_INDEX` rows. The earlier explanation (delisted names) was wrong.
- The database is in binary storage mode: `eod_prices` is empty, so the listing's
  `lastPriceDate` is null for every symbol. Last-bar dates live in the binary state index
  (`eod_binary_state.sqlite`, all 9,076 NSE rows VERIFIED).
- `bhavcopy_coverage_v1` holds one receipt per imported trading date per exchange (29 dates
  each for NSE, NSE_INDEX, BSE, BSE_INDEX), which gives the session calendar.
- With the 10-session rule (latest 11 Dec 2026, 10th session 30 Nov 2026): NSE equities
  3,325 -> about 3,269; NSE indices 178 -> 138; BSE 22,742 -> about 5,300 (still above the
  5,000 native target cap, which the summary reports as before).

## Change

- **Rust** `src-tauri-shell/src/database/symbol_search.rs`: new read-only Tauri command
  `list_recently_traded_symbols` (`ListRecentlyTradedSymbolsInput { exchange, seriesFilter,
  sessions, limit }` -> `RecentlyTradedSymbols { symbols, listedCount, excludedCount,
  sessions, cutoffs }`). It lists symbols exactly as `list_symbols` does (same series filter,
  active instruments only, NSE plus NSE_INDEX), then per exchange:
  - last bar = the later of the binary state index's `last_date` and SQLite's
    `MAX(eod_prices.date)`;
  - cutoff = the `sessions`-th most recent `bhavcopy_coverage_v1.trade_date` on or before the
    exchange's latest bar (`basis: "sessions"`); without enough receipts, about
    `sessions` weekdays back in calendar days (`"calendar"`); with no bar dates at all,
    nothing is excluded (`"unknown"`);
  - a symbol is left out only when its last bar is known and older than the cutoff. Symbols
    with no known bar stay (the scan reports them as before).
  It uses its own read-only connection. Registered in `database.rs` and `main.rs`.
- **Bridge**: `listRecentlyTradedSymbols` in `src/types/desktop.ts`, `src/platform/types.ts`,
  `src/platform/tauriDesktop.ts`.
- **Renderer** `src/features/scanner/dailyScan.ts`: `DAILY_SCAN_ACTIVE_SESSIONS = 10`,
  `listDailyScanUniverse`, `formatDailyScanDate`; `formatDailyScanSummary` adds
  "Left out 56 symbols not traded in the last 10 sessions (no bar since 30 Nov 2026)."
- `src/components/ScannerWindow.tsx`: a whole-exchange Daily Scan and its "Whole exchange
  (N symbols)" label use `listDailyScanUniverse`; the 5,000 cap and its message are
  unchanged. The Run tab, watchlist and active-chart scans are unchanged.

## Tests

- Rust (`symbol_search::tests`): `sl2_recently_traded_uses_the_tenth_coverage_session_per_exchange`,
  `sl2_recently_traded_falls_back_to_calendar_days_and_sqlite_dates`,
  `sl2_recently_traded_keeps_everything_when_no_bar_dates_are_known`,
  `sl2_recently_traded_rejects_a_blank_exchange_and_reads_compact_dates`.
- New `src/features/scanner/__tests__/dailyScanActiveUniverseSL2.test.ts`.
- `dailyScanSL1LayoutLA1.test.ts` (deliberate): the whole-exchange listing assertion now
  checks the `listDailyScanUniverse` call instead of `maxSymbols: dailyWholeExchange ? ...`.

## Intentionally not changed

`list_symbols` and the Symbols sidebar; Market Movers; the Run tab's Max symbols and its
scans; the 5,000 cap; native scanner contract (`universe.activeOnly` untouched); detection,
scoring, cache, alerts; slices B and D.

## Risks to watch

- A database without coverage receipts uses the calendar fallback (slightly more lenient
  around holidays).
- A binary index that is not bootstrapped or has DIRTY rows gives no date for those symbols;
  they are kept, not dropped.
- Rust was hand-formatted; `rustfmt --check` must pass before the commit.

## Backup

`backups\pre_opencode_changes_20261216_140848_sl2_daily_scan_active_symbols` in the worktree.
