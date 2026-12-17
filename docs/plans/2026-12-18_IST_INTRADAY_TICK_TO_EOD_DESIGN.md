# Intraday Data and Custom Time Frames: Tick to EOD Design (IEOD-01 design, 18 December 2026, IST)

**Baseline:** `main@85c34c5` (PR #271 merged).
**Status:** **Draft for the owner's approval. Nothing in this document is built.** No source file, storage format or database table changes with this document. Implementation starts only after the owner approves the design and says to start.
**Roadmap link:** this is the "design first" step of phase IEOD-01 in the [engineering roadmap](../EOD_CROSS_PLATFORM_DEPENDENCY_RENDERING_IMPLEMENTATION_PLAN.html) (revision 1, 28 November 2026). It also fixes the design inputs for IEOD-02 (storage and aggregation) and IEOD-04 (intraday UI). IEOD-03 (live streaming) is out of scope here.

## 1. What the owner asked for

Decided by the owner on 18 December 2026 (IST):

1. Add intraday charts, "from tick by tick data, 1 second to EOD".
2. Time frames are custom as well, as in AmiBroker and TradingView.
3. Data comes from **CSV import**. No broker feed and no downloader in this work.
4. **1-second bars are built from ticks only.** There is no 1-second file import.

Still to be approved by the owner: the defaults in section 2.

## 2. Decisions for the owner

Each line is a default this design takes. Any of them can be changed before implementation starts; the section that explains it is named at the end of the line.

| # | Question | Default in this design |
|---|----------|------------------------|
| D1 | When does a day start for a market that trades 24 hours, such as BTCUSD? | Midnight UTC, which is 5:30 AM IST. The other choice is midnight IST. (§5) |
| D2 | Which clock do intraday charts show? | IST for every symbol. The other choice is each market's own clock. (§5) |
| D3 | What happens to bad ticks, such as the BTCUSD trade at 143,449 while the market was near 85,300? | Every tick is kept in the store. A tick more than 1% away from the trades around it is left out of bar prices. The filter can be switched off. (§7) |
| D4 | How long are ticks kept? | Until the owner deletes them. The BTCUSD sample needs about 8.5 MB of disk per day. (§4) |
| D5 | What happens to rows outside market hours in NSE bar files? | A row outside 09:15 to 15:30 is kept when it has a price move or volume (for example the Muhurat session). A flat row with zero volume is skipped and counted in the import report. (§8) |
| D6 | Where do bars of several days, weeks or months start? | At the first trading day of each calendar year, so a 3-month bar is a calendar quarter. (§6) |
| D7 | Are intraday prices adjusted for splits and bonuses? | Not in the first version. Intraday charts show prices as imported. Daily and higher charts keep today's adjusted behaviour. (§10) |
| D8 | Which exchange name does a symbol such as BTCUSD get? | The name typed in the import dialog, as in today's CSV import. The owner picks the market hours for a new exchange name once, at first import. (§5) |

## 3. What the two sample files show

Both files were sent by the owner on 18 December 2026. All figures below were measured on the files.

### 3.1 `BTCUSD_2026-10.csv` (trade ticks)

- Header `product_symbol,price,size,timestamp,buyer_role`. One row per trade. 6,929,012 rows, 364 MB, one symbol.
- 1 October 2026 00:00:00.225703 to 26 October 2026 23:59:59.625510. Trades on all 26 days, around the clock, weekends included. 108,878 to 432,767 trades a day.
- Time has microseconds. 9 rows have no fraction (an exact second). The file does not state its time zone. The busiest hours are 13 to 15 and the quietest 20 to 23, which fits UTC. This is inferred and not confirmed.
- Rows are in time order and no two rows share a time. The busiest second holds 1,107 trades. 1,612,125 seconds and 37,382 of the 37,440 minutes hold at least one trade. The longest gap without a trade is 47 minutes 36 seconds.
- Price moves in steps of 0.5, except 257 rows with 2 to 8 decimals. Size is a whole number from 1 to 23,907. `buyer_role` is `maker` or `taker`, about half each.
- 13 trades sit more than 1% away from the trades before and after them. The largest is 143,449.0 at 15:33:06 on 5 October, while the trades around it were near 85,300.

### 3.2 `BANKNIFTY_Intraday.csv` (1-minute bars)

- Header `Ticker,Date,Time,Open,High,Low,Close,Volume,OpenInterest`. 200,000 rows, one symbol, 538 dates from 24 September 2024 to 20 November 2026.
- A normal day has 375 rows from 09:15:00 to 15:29:00, so the time is the start of the bar. 15 days carry one more row at 15:30.
- Rows are in time order with no duplicate. Open interest is always 0. Volume is 0 in 71,980 rows.
- 92 rows fall outside 09:15 to 15:30: the evening session of 1 November 2024, rows from 09:08 or 09:10 on three days, and flat rows at night or on weekend dates.

### 3.3 What this means

- The daily file format (`EOD1`) stores a date and no time, so intraday data needs its own files. The roadmap also says not to extend `EOD1` in place.
- Ticks need microsecond times, a buyer or seller side, and prices with up to 8 decimals.
- A chart must never load a whole month of ticks. Every read is a bounded time range.
- NSE hours do not fit every symbol. Market hours and the day start belong to the exchange, not to the app.
- Some ticks are bad. The store keeps them; the bars filter them.

## 4. Storage

### 4.1 Two intraday stores beside the unchanged daily store

| Store | Holds | Filled by | Partition |
|-------|-------|-----------|-----------|
| Ticks | One record per trade | Tick CSV import | One file per symbol per UTC day |
| 1-minute bars | One record per minute that has data | Built from ticks, or imported from a 1-minute bar CSV | One file per symbol per UTC month |

- **No stored 1-second bars.** Time frames in seconds are built from ticks at read time. A chart page is capped at 4,096 bars (today's `MAX_CHART_PAGE_BARS`) and one request at 2,000,000 ticks (§9), so every read stays bounded: 4,096 bars of 30 seconds read about 1.4 days of ticks, about 12 MB on the BTCUSD sample. A stored 1-second copy of the same sample would add 103 MB (46% more disk) and one more store to keep in step, for no visible gain.
- **A symbol's finest time frame is its finest stored data.** A symbol with ticks can show tick, second, minute and higher time frames. A symbol with only 1-minute bars can show 1 minute and higher.
- **Daily and higher time frames keep reading the daily file** (`eod_data/`, or `eod_adjusted/` when adjusted) when the symbol has one. This keeps official NSE/BSE closes and corporate-action adjustment exactly as they are today.
- **A symbol with intraday data and no daily file** (BTCUSD) gets a daily file built from its 1-minute bars, in the same `EOD1` format, so D, W, M, Q and Y work through the existing code. Its origin is recorded in SQLite, and it is rebuilt when its 1-minute bars change. Where this file lives (`eod_data/` or a new sibling folder) is settled in phase I4, before any write.

### 4.2 Folder layout

```
<db>/intraday/ticks/<EXCHANGE>/<SYMBOL>/<YYYY>/<YYYYMMDD>.tkt
<db>/intraday/bars_1m/<EXCHANGE>/<SYMBOL>/<YYYYMM>.ibr
```

- `<EXCHANGE>` and `<SYMBOL>` pass the existing `storage_paths::validate_component` checks. Dates in file names are UTC.
- `eod_data/` and `eod_adjusted/` are not touched by any intraday write, except the built daily file of §4.1 for symbols that have no daily source.

### 4.3 File header (128 bytes, both stores)

All numbers are little-endian, as in `EOD1`.

| Bytes | Field |
|-------|-------|
| 0..4 | Magic: `TKT1` for ticks, `IBR1` for bars |
| 4..6 | Version (u16), 1 |
| 6..8 | Record size (u16): 32 for ticks, 64 for bars |
| 8..16 | Record count (u64) |
| 16..20 | Price scale (u32), 100,000,000 by default (8 decimals) |
| 20..24 | Size scale (u32), 1 by default; 1,000 allows sizes with 3 decimals |
| 24..56 | Symbol (32 bytes, null-padded) |
| 56..72 | Exchange (16 bytes, null-padded) |
| 72..80 | Partition start (i64, UTC microseconds, inclusive) |
| 80..88 | Partition end (i64, UTC microseconds, exclusive) |
| 88..92 | Bar length in seconds (u32): 0 for ticks, 60 for 1-minute bars |
| 92..96 | Record kind (u32): 1 = trade. 2 (quote) and 3 (depth) are reserved and not written |
| 96..100 | CRC-32 of all records (u32), computed by a small function in this repository |
| 100..128 | Reserved, zero |

### 4.4 Tick record (32 bytes)

| Bytes | Field |
|-------|-------|
| 0..8 | Time (i64, microseconds since 1 January 1970 UTC) |
| 8..16 | Price (i64, scaled) |
| 16..24 | Size (u64, scaled) |
| 24..28 | Flags (u32). Bits 0-1: side. 0 = unknown, 1 = buyer was the taker (a buy), 2 = buyer was the maker (a sell). Other bits zero |
| 28..32 | Sequence (u32): 0 for the first record at a time, 1 for the next record with the same time, and so on |

Records are sorted by time, then sequence. Only trades that were in a source file are stored; no tick is invented.

### 4.5 Bar record (64 bytes)

| Bytes | Field |
|-------|-------|
| 0..8 | Bar start (i64, microseconds since 1 January 1970 UTC) |
| 8..40 | Open, High, Low, Close (4 × i64, scaled) |
| 40..48 | Volume (u64, scaled): the sum of trade sizes in the bar |
| 48..56 | Open interest (u64): the last value in the bar, 0 when the source has none |
| 56..60 | Trade count (u32): 0 for an imported bar |
| 60..64 | Flags (u32). Bit 0: built from ticks. Bit 1: imported. Bit 2: outside market hours. Bit 3: the spike filter left out at least one tick |

A minute with no trade and no imported row has no record. Gaps stay gaps; no bar is filled in.

### 4.6 Disk use on the samples

| Data | CSV | Stored |
|------|-----|--------|
| BTCUSD ticks, 26 days, 6,929,012 trades | 364 MB | 222 MB (about 8.5 MB a day) |
| BTCUSD 1-minute bars built from them, 37,382 bars | n/a | 2.4 MB |
| BANKNIFTY 1-minute bars, 200,000 rows | 14.9 MB | 12.8 MB |

Fixed-size records are chosen over compressed chunks: a time is found by binary search, a damaged file is easy to detect, and no compression library is added. This follows the roadmap rule of zero new dependencies by default.

### 4.7 Writes, tracking and recovery

- Every partition file is written whole to a temporary file, synced, and then replaces the old file. No intraday file is edited in place. This is the contract the daily store uses for rewrites since Wave 5a.
- An additive SQLite table `intraday_partition_state` holds one row per partition file: exchange, symbol, store, partition, record count, first and last time, CRC-32, the fingerprint of the tick partitions a bar partition was built from, the spike-filter setting it was built with, and the update time.
- A read checks the header, the record count against the file length, and the CRC-32. A file that fails is reported and not charted. A 1-minute partition whose fingerprint or filter setting no longer matches its ticks is rebuilt from ticks before it is read.
- Intraday writes take the existing price-store operation lock, so they never run beside a Bhavcopy, Corporate Actions, Manual Import or Quote Editor write.

## 5. Market profiles: hours, day start and clock

`EOD1` needs no market hours. Intraday bars do.

Each exchange name has one profile:

| Field | NSE and BSE | 24-hour market |
|-------|-------------|----------------|
| Offset from UTC | +05:30 | +00:00 |
| Session | 09:15 to 15:30 | 00:00 to 24:00 |
| Trading days | Monday to Friday, plus the special sessions the app's calendar already knows | Every day |
| Day start | 09:15 | 00:00 at the profile's offset |

- A new exchange name gets its profile once, in the import dialog: "NSE hours", "24 hours", or typed hours and offset.
- **Storage is always UTC.** The profile is used for three things only: where a trading day starts, where intraday bars are anchored, and which rows count as outside market hours.
- **Display clock (D2):** times on the axis, the crosshair and the data window are shown in IST. A setting can switch a chart to the market's own clock.
- **Limit of the first version:** a profile has one fixed offset. Markets that change their clocks in summer (for example the United States) need a time-zone table, which would be a new dependency. They are out of scope until the owner asks for them.

## 6. Time frames

### 6.1 The model

A time frame is a count and a unit:

```
{ count: positive whole number, unit: tick | second | minute | hour | day | week | month | quarter | year }
```

- Today's `D`, `W`, `M`, `Q` and `Y` become 1 day, 1 week, 1 month, 1 quarter and 1 year. Saved workspaces, layouts, drawings and settings that hold these letters keep loading unchanged.
- Text form, for typing and saving: `100t`, `1s`, `30s`, `1m`, `7m`, `2h`, `1D`, `3D`, `2W`, `1M`. The lower-case `m` is minutes and the upper-case `M` is months.
- Limits: 1 to 10,000 ticks; 1 to 3,599 seconds; 1 to 1,439 minutes; 1 to 23 hours; 1 to 365 days; 1 to 52 weeks; 1 to 12 months.

### 6.2 How bars are built

| Unit | Built from | Bar starts |
|------|-----------|------------|
| tick | Ticks | Every `count` trades, counted from the day start, so the same bars appear wherever the chart begins loading |
| second | Ticks | Session start, then every `count` seconds |
| minute, hour | 1-minute bars | Session start, then every `count` minutes or hours |
| day and higher | The daily file | As today for 1 day, week, month, quarter and year. Several days, weeks or months are counted from the first trading day of each calendar year (D6) |

- An intraday bar never crosses a session end or a day start. The last bar of a session can be shorter: 60-minute bars on NSE run 09:15, 10:15, 11:15, 12:15, 13:15, 14:15 and 15:15 to 15:30.
- A bar's time is its start, as in the BANKNIFTY sample.
- A row outside market hours (a special session) forms its own bars, anchored at its first row.
- Bar prices are open = first trade, high, low, close = last trade; volume is the sum of sizes; trade count is the number of trades. The result is the same on every run and on every platform.

### 6.3 Choosing a time frame in the app

- The chart header keeps its buttons and gains intraday presets (1m, 5m, 15m, 1h) and a box to type any time frame, such as `7m` or `90s`.
- The owner can pin typed time frames to the header and remove them again.
- A time frame finer than the symbol's stored data is shown as unavailable, with the reason ("BANKNIFTY has 1-minute bars; 30 seconds needs ticks").
- Existing time frame shortcuts keep working for D, W, M, Q and Y.

## 7. Bad ticks (D3)

- The tick store keeps every imported trade unchanged.
- When bars are built, a trade is left out of the bar's open, high, low and close when its price is more than the threshold away from the last accepted trade and one of the next five trades is back within the threshold of that last accepted trade. Its size still counts in volume, and the bar is flagged.
- The threshold is one database setting, 1% by default. On the BTCUSD sample 1% leaves out 13 of 6,929,012 trades; 0.5% leaves out 21 and 2% leaves out 8.
- The setting used is recorded with every built 1-minute partition. Changing it rebuilds the bars from ticks. Switching the filter off shows every tick in the bars.
- A real fast move is not filtered, because the trades after it do not return to the old price.

## 8. CSV import

### 8.1 Tick files

- Columns, by header name: symbol (`product_symbol`, `symbol`, `ticker`; optional when the dialog names the symbol), `price`, `size` (or `quantity`, `volume`), time as one column (`timestamp`) or as `date` and `time`, and an optional side (`buyer_role` with `maker` / `taker`, or `side` with `buy` / `sell`).
- Time accepts `YYYY-MM-DD HH:MM:SS` with zero to six decimals of a second.
- **The time zone of the file is chosen in the dialog** (UTC, IST or an offset). The importer does not guess it.
- The file is read as a stream. A 364 MB file is never held in memory.
- The preview shows the first 100 rows as they will be stored, with times in both the file's zone and IST, before anything is written.

### 8.2 1-minute bar files

- Columns as in the BANKNIFTY sample: `Ticker`, `Date`, `Time`, `Open`, `High`, `Low`, `Close`, `Volume`, `OpenInterest`; a single `timestamp` column is also accepted. Volume and open interest are optional.
- The time is the start of the bar. A file whose rows are not on whole minutes, or that holds another bar size, is refused with a clear message. Other bar sizes are not imported in the first version.
- Rows outside market hours follow D5: kept when they have a price move or volume, skipped and counted when they are flat with zero volume.

### 8.3 Rules for both

- A row is rejected and listed in the import report when it cannot be read, its price is zero or negative, its size is negative, or a bar's high is below its low.
- **Importing the same file twice changes nothing.** A tick is the same tick when time, price, size and side are equal. When a file itself holds the same tick more than once, that many copies are kept. A bar is the same bar when symbol and start time are equal; the dialog asks whether a different bar at the same time replaces the stored one or is skipped, as today's CSV import does for duplicate dates.
- Rows that are out of time order are sorted. Rows at the same time keep their file order.
- When a symbol has both ticks and imported 1-minute bars for the same minute, the bar built from ticks is used.
- After the import, the report shows rows read, stored, skipped as duplicates, skipped outside market hours, rejected, the first and last time, and the number of trades the spike filter left out of bars.
- A cancelled or failed import leaves every partition as it was before or fully written. No partition is left half written.

## 9. Reading data for a chart

- New versioned commands return bars for one symbol, one time frame and one bounded range, in pages of at most 4,096 bars, following the paged history contract of IPC-01 (`CHART_HISTORY_VERSION` and `MAX_CHART_PAGE_BARS` in `src-tauri-shell/src/database/eod_data.rs`). The backend builds the bars; the renderer never receives raw ticks for a whole range.
- One request reads at most 2,000,000 ticks (64 MB). A request that would need more returns fewer bars and the point to continue from.
- Times cross to the renderer as whole microseconds in a number. They stay exact until the year 2255.
- A page carries the data's finest time frame and whether the spike filter left anything out, so the chart can say so.

## 10. What changes in the app, by phase

Each phase is one small pull request into `main`, with its own tests and document updates. No phase adds a dependency. Rust changes pass `rustfmt --check` and the focused Rust tests before they are published, as `AGENTS.md` requires.

| Phase | Content | Checks before the next phase |
|-------|---------|------------------------------|
| I1 | File formats of §4 as Rust codecs: write, read, validate, CRC-32. No app behaviour changes | Golden-byte tests on every field; corrupt and cut-off files are refused; `EOD1` tests unchanged |
| I2 | Market profiles (§5) and the time frame model (§6.1, §6.2) as pure functions in Rust and TypeScript | Bar boundaries for NSE and 24-hour profiles; old `D/W/M/Q/Y` values still load |
| I3 | Tick CSV import (§8.1, §8.3) into the tick store, with the import report | A cut of the BTCUSD sample as a fixture; import twice gives identical bytes; cancel leaves no partial file |
| I4 | 1-minute bars built from ticks with the spike filter (§7), 1-minute bar CSV import (§8.2), the built daily file for symbols without one | Exact bars against a hand-checked fixture; a cut of the BANKNIFTY sample; rebuild after a filter change |
| I5 | Bounded read commands and aggregation to any time frame (§9) | Exact bars for tick, second, minute and hour frames; the roadmap's 1 million and 10 million record benchmarks |
| I6 | Chart: intraday time frames, the typed time frame box, time-of-day axis labels, day and session separators | D, W, M, Q and Y charts unchanged on screen; the owner's check on Windows |
| I7 | Drawings, indicators, layouts, export and scanner behaviour on intraday charts | Drawings keep their bars across time frame changes; indicator values match a reference; the owner's check on Windows |

About 39 renderer files name the time frame type today. I6 and I7 change them in small groups: the type itself (`src/engine/UnifiedStyleContracts.ts`), the axis and bucket code (`src/engine/ScaleManager.ts`), aggregation (`src/features/charts/chartDataUtils.ts`), the header (`src/components/ChartHeader.tsx`), saved workspaces (`src/features/workspace/workspacePersistence.ts`), the native menu (`src/platform/types.ts`) and shortcuts.

Intraday charts in the first version (D7): prices are shown as imported, with no split or bonus adjustment. The Scanner, Chart Patterns and alerts keep running on daily data until I7 decides, per feature, what runs on intraday bars.

## 11. Out of scope

- Live or streaming data, brokers and downloaders (IEOD-03).
- Quote and depth records. The format reserves their record kinds and writes neither.
- Importing 1-second bars (decided by the owner) and bar sizes other than 1 minute.
- Markets whose clocks change in summer.
- Corporate-action adjustment of intraday prices.
- Tick replay.

## 12. Rules this design keeps

- `EOD1` files and their byte format are unchanged. No intraday write touches `eod_data/` or `eod_adjusted/` of a symbol that has a daily source.
- SQLite changes are additive: one new table, no change to an existing table.
- No new dependency. Dates and CSV reading use `chrono` and `csv`, which the backend already has.
- No tick or bar is invented, filled in or smoothed. Gaps stay gaps.
- Every intraday write is whole-file and synced; every read is bounded.
- The owner rebuilds the portable Windows build himself after each merged phase that changes the app.
