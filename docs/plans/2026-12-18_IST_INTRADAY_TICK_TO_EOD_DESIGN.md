# Intraday Data and Custom Time Frames: Tick to EOD Design (IEOD-01 design, 18 December 2026, IST)

**Baseline:** `main@85c34c5` (PR #271 merged).
**Revision:** 2 (18 December 2026). The owner said the platform is a standalone advanced charting platform, not only for NSE and BSE. Revision 1 built NSE hours, an NSE and BSE market profile and an IST clock into the design. Revision 2 removes them: trading hours are settings the user sets (section 5, after AmiBroker's Intraday settings dialog) and the time frame chooser follows TradingView's menu (section 6.3).
**Status:** **Merged as the working design (PR #272). Phase I1 is merged (PR #273;** [record](../changes/2026-12-18_IEOD_I1_INTRADAY_FILE_FORMATS.md)**) and phase I2 is merged (PR #274;** [record](../changes/2026-12-18_IEOD_I2_INTRADAY_SETTINGS_TIME_FRAMES.md)**). Phase I3 is merged (PR #275;** [record](../changes/2026-12-18_IEOD_I3_TICK_CSV_IMPORT.md)**); in it the owner chose that the checksum also covers the file header (§4.3). Phase I4 is merged (PR #276;** [record](../changes/2026-12-18_IEOD_I4_MINUTE_BARS.md)**) and phase I5 is merged (PR #278;** [record](../changes/2026-12-18_IEOD_I5_BOUNDED_READS.md)**). On 19 December 2026 the owner chose the import dialog of §8 as the next piece; it is merged (PR #279;** [record](../changes/2026-12-19_IEOD_INTRADAY_IMPORT_DIALOG.md)**). He then started phase I6; it is merged in two parts (PR #280 and PR #281;** [record](../changes/2026-12-19_IEOD_I6_INTRADAY_CHARTS.md)**). He then started phase I7; it is merged (PR #282;** [record](../changes/2026-12-19_IEOD_I7_CHART_TOOLS.md)**). He then started phase I8, the last; it is merged (PR #283;** [record](../changes/2026-12-19_IEOD_I8_RANGE_BARS.md)**). He then asked for this design to be read again against the code and for three things it names and no screen reached to be built: the spike filter setting (§7), the chart's notices (§9) and deleting a symbol's intraday data (D4). They are merged (PR #284;** [record](../changes/2026-12-19_IEOD_REVIEW_GAPS.md)**), and he checked them on Windows. He then asked for the fourth item of that review: a trading day of more than 2,000,000 trades is read in parts (§9). It is merged (PR #286;** [record](../changes/2026-12-19_IEOD_BUSY_DAY_READ.md)**). All four items of that review are built.** Decisions D1-D11 stand as written unless he changes one.
**Roadmap link:** this is the "design first" step of phase IEOD-01 in the [engineering roadmap](../EOD_CROSS_PLATFORM_DEPENDENCY_RENDERING_IMPLEMENTATION_PLAN.html) (revision 1, 28 November 2026). It also fixes the design inputs for IEOD-02 (storage and aggregation) and IEOD-04 (intraday UI). IEOD-03 (live streaming) is out of scope here.

## 1. What the owner asked for

Decided by the owner on 18 December 2026 (IST):

1. Add intraday charts, "from tick by tick data, 1 second to EOD".
2. Time frames are custom as well, as in AmiBroker and TradingView.
3. Data comes from **CSV import**. No broker feed and no downloader in this work.
4. **1-second bars are built from ticks only.** There is no 1-second file import.
5. **The platform is a standalone advanced charting platform, not only for NSE and BSE.** Bhavcopy and Corporate Actions are being decoupled and will be plugins. The owner sent AmiBroker's Intraday settings dialog and TradingView's time frame menu as the examples to follow.

Still to be approved by the owner: the defaults in section 2.

### 1.1 The rule that follows: no market is built into the core

- The core ships no exchange's trading hours, holidays, time zone or special sessions. This is the same boundary as the [lean core and plugin plan](2026-12-08_IST_LEAN_CORE_AND_PLUGIN_SYSTEM_IMPLEMENTATION_PLAN.html) (8 December 2026), which makes the core market-agnostic and moves the India features into plugins.
- Trading hours, the day start and the first day of the week are **settings** (section 5). A new database starts neutral: 24 hours, no filtering, no session set.
- Import stores every valid row, whatever its time. Hours only decide what a chart shows.
- A market plugin can later offer its market's hours as a ready-made choice, and its special-session dates through the plugin SDK's existing `ExchangeCalendarProvider`. Both are SDK work for a later design and not part of this one.
- BANKNIFTY and BTCUSD appear in this document only as the owner's two sample files and as test data. No rule in the design depends on either.

## 2. Decisions for the owner

Each line is a default this design takes. Any of them can be changed before implementation starts; the section that explains it is named at the end of the line.

| # | Question | Default in this design |
|---|----------|------------------------|
| D1 | When does a day start, for daily bars built from intraday data? | "Exchange time": midnight to midnight on the market's own clock, as in the AmiBroker dialog. The other choices are the PC's local time, or the day and night session times. (§5) |
| D2 | Which clock do intraday charts show? | The PC's local time. The other choices are the market's own clock (the roadmap's "exchange-local display"), UTC, or a typed offset. (§5) |
| D3 | What happens to bad ticks, such as the BTCUSD trade at 143,449 while the market was near 85,300? | Every tick is kept in the store. A tick more than 1% away from the trades around it is left out of bar prices. The filter can be switched off. (§7) |
| D4 | How long are ticks kept? | Until the owner deletes them. The BTCUSD sample needs about 8.5 MB of disk per day. (§4) File > Intraday Settings deletes one symbol's intraday data after the symbol is typed again; daily data imported on its own is never touched. |
| D5 | What happens to rows outside trading hours? | Nothing is dropped at import. Every valid row is stored, and the Filtering setting decides what a chart shows. A new database shows 24 hours with no session set. (§5, §8) |
| D6 | Where do bars of several days, weeks or months start? | At the first trading day of each calendar year, so a 3-month bar is a calendar quarter. Weeks start on Monday, as today; the first day of the week is a setting. (§5, §6) |
| D7 | Are intraday prices adjusted for splits and bonuses? | Not in the first version. Intraday charts show prices as imported. Daily and higher charts keep today's adjusted behaviour. (§10) |
| D8 | Do intraday settings belong to the database or to each exchange name? | To the database, as in AmiBroker, with an optional override per exchange name, because one database can hold symbols of several markets. The exchange name stays the one typed in the import dialog, as today. (§5) |
| D9 | What about markets whose clocks change in summer? | The first version takes one fixed offset from UTC per market. Correct summer time needs a time-zone table, which is a new dependency and so needs the owner's approval under the roadmap's rule. (§5) |
| D10 | When are range bars built? | Ranges are in the time frame model and the menu from the start. They are built in their own phase (I8), after the time-based frames work. (§6, §10) |
| D11 | Which time frames sit on the toolbar of a new install? | D, W, M, Q and Y, as today. Any other time frame is added with its star. (§6.3) |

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
- 92 rows fall outside 09:15 to 15:30: an evening session on 1 November 2024, rows from 09:08 or 09:10 on three days, and flat rows at night or on weekend dates.

### 3.3 What this means

- The daily file format (`EOD1`) stores a date and no time, so intraday data needs its own files. The roadmap also says not to extend `EOD1` in place.
- Ticks need microsecond times, a buyer or seller side, and prices with up to 8 decimals.
- A chart must never load a whole month of ticks. Every read is a bounded time range.
- One file trades 09:15 to 15:30 on weekdays and the other trades around the clock. No hours can be built into the app: hours, the day start and the clock are settings the user sets.
- Some ticks are bad. The store keeps them; the bars filter them.

## 4. Storage

### 4.1 Two intraday stores beside the unchanged daily store

| Store | Holds | Filled by | Partition |
|-------|-------|-----------|-----------|
| Ticks | One record per trade | Tick CSV import | One file per symbol per UTC day |
| 1-minute bars | One record per minute that has data | Built from ticks, or imported from a 1-minute bar CSV | One file per symbol per UTC month |

- **No stored 1-second bars.** Time frames in seconds are built from ticks at read time. A chart page is capped at 4,096 bars (today's `MAX_CHART_PAGE_BARS`) and one request at 2,000,000 ticks (§9), so every read stays bounded: 4,096 bars of 30 seconds read about 1.4 days of ticks, about 12 MB on the BTCUSD sample. A stored 1-second copy of the same sample would add 103 MB (46% more disk) and one more store to keep in step, for no visible gain.
- **A symbol's finest time frame is its finest stored data.** A symbol with ticks can show tick, second, minute and higher time frames. A symbol with only 1-minute bars can show 1 minute and higher.
- **Daily and higher time frames keep reading the daily file** (`eod_data/`, or `eod_adjusted/` when adjusted) when the symbol has one. This keeps the closes of an imported daily file, and any adjustment made to it, exactly as they are today. A setting can switch a database to daily bars built from intraday data instead (§5).
- **A symbol with intraday data and no daily file** (BTCUSD) gets a daily file built from its 1-minute bars, in the same `EOD1` format, so D, W, M, Q and Y work through the existing code. Its origin is recorded in SQLite, and it is rebuilt when its 1-minute bars change or when a setting that moves the day start changes (§5). Phase I4 settled where this file lives: in a folder of its own, `intraday/daily_built/` (§4.2), so that no intraday code writes into `eod_data/` or `eod_adjusted/`. Until the settings of §5 are stored, its day runs from midnight to midnight on the market time zone the database has stored, or on UTC when it has none.

### 4.2 Folder layout

```
<db>/intraday/ticks/<EXCHANGE>/<SYMBOL>/<YYYY>/<YYYYMMDD>.tkt
<db>/intraday/bars_1m/<EXCHANGE>/<SYMBOL>/<YYYYMM>.ibr
<db>/intraday/daily_built/<EXCHANGE>/<SYMBOL>.eod
```

- `<EXCHANGE>` and `<SYMBOL>` pass the existing `storage_paths::validate_component` checks. Dates in file names are UTC.
- `eod_data/` and `eod_adjusted/` are not touched by any intraday write. The built daily file of §4.1, for symbols that have no daily source, is an `EOD1` file under `intraday/daily_built/` (settled in phase I4). It is removed when the symbol gets a daily file of its own.
- `<db>/intraday/import_staging/` exists only while an import runs (§4.7). Deleting a database removes the whole `intraday/` folder with it.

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
| 100..104 | CRC-32 of header bytes 0..100 (u32). Added in phase I3 on the owner's decision of 18 December 2026, before the app wrote any file, so the version stays 1 |
| 104..128 | Reserved, zero |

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
| 60..64 | Flags (u32). Bit 0: built from ticks. Bit 1: imported. Bit 2: reserved, zero (trading hours are a view setting and are never stored in a bar). Bit 3: the spike filter left out at least one tick |

A minute with no trade and no imported row has no record. Gaps stay gaps; no bar is filled in.

### 4.6 Disk use on the samples

| Data | CSV | Stored |
|------|-----|--------|
| BTCUSD ticks, 26 days, 6,929,012 trades | 364 MB | 222 MB (about 8.5 MB a day) |
| BTCUSD 1-minute bars built from them, 37,382 bars | n/a | 2.4 MB |
| BANKNIFTY 1-minute bars, 200,000 rows | 14.9 MB | 12.8 MB |

Fixed-size records are chosen over compressed chunks: a time is found by binary search, a damaged file is easy to detect, and no compression library is added. This follows the roadmap rule of zero new dependencies by default.

### 4.7 Writes, tracking and recovery

- Every partition file is written whole to a temporary file, synced, and then replaces the old file. No intraday file is edited in place. This is the contract the daily store uses for rewrites since Wave 5a. The tick import (phase I3) writes its finished day files in `<db>/intraday/import_staging/`, moves them into place only after every day of the import is ready, and empties that folder when an import starts and ends. The 1-minute bar import and every rebuild of bars (phase I4) write their month files through the same folder.
- An additive SQLite table `intraday_partition_state` holds one row per partition file: exchange, symbol, store, partition, record count, first and last time, CRC-32, the price and size scale (added in phase I3), the fingerprint of the tick partitions a bar partition was built from, the spike-filter setting it was built with, and the update time. The files are the truth: an import corrects the row of every day it reads.
- A read checks the header and its CRC-32, the record count against the file length, and the CRC-32 of the records. A file that fails is reported and not charted. A 1-minute partition whose fingerprint or filter setting no longer matches its ticks is rebuilt from ticks by the refresh of phase I4, which every import runs. A read never writes (phase I5): it reads the stored partition and reports the month as not current, so the chart can say so and offer the rebuild.
- Intraday writes take the existing price-store operation lock, so they never run beside another write to the price store, whether it comes from the core (Manual Import, Quote Editor) or from a plugin.

## 5. Intraday settings (no market is built in)

`EOD1` needs no trading hours. Intraday bars do. The core does not know any market's hours, so the user sets them, in an **Intraday settings** dialog modelled on AmiBroker's.

### 5.1 Where the settings live

- Settings belong to the database, as AmiBroker's do.
- One database can hold symbols of several markets, because the store is already divided by exchange name. So an exchange name can carry its own copy of the settings, which then replaces the database's settings for its symbols (D8). An exchange name is only the label typed at import; the core attaches no meaning to it.
- The chart clock (D2) is a view setting of the app, not of a database.

### 5.2 The settings

| Setting | Choices | A new database starts with | In AmiBroker's dialog |
|---------|---------|----------------------------|-----------------------|
| Filtering | Show 24 hours (no filtering); day session only; night session only; day and night session only | Show 24 hours | Filtering |
| Filter weekends | On or off. Hides Saturday and Sunday on the market's clock | Off | Filter weekends |
| Day session | Start and end, as HH:MM on the market's clock | Not set (00:00 to 00:00) | Trading hours, Day session (RTH) |
| Night session | Start and end, as HH:MM on the market's clock. May cross midnight | Not set (00:00 to 00:00) | Trading hours, Night session (ETH) |
| Daily bars use | Exchange time (midnight to midnight on the market's clock); local time (midnight to midnight on the PC's clock); day and night session times (the day begins at the start of the night session and ends at the end of the day session) | Exchange time (D1) | Daily time-compression uses |
| First day of week | Monday to Sunday | Monday | Weekly time-compression uses |
| Market time zone | An offset from UTC in steps of 15 minutes, such as +00:00, +05:30 or -05:00 | The time zone chosen for the first intraday file imported (§8) | Time shift |
| Daily charts read | The daily file when the symbol has one; or always bars built from intraday data | The daily file when the symbol has one | Allow mixed EOD/Intraday data |
| Bar time shows | The start or the end of the bar's interval | The start | Not in this dialog; added here |
| Chart clock (app) | The PC's local time; the market's clock; UTC; a typed offset | The PC's local time (D2) | Not in this dialog; TradingView shows it under the chart |

Two entries of the AmiBroker dialog are not taken over in the first version:

- "Request data on save (external RT sources only)" belongs to live data sources, which are out of scope (§11).
- "Aux1,2 aggregation mode": the bar record has one extra field, open interest, and a longer bar takes its last value. A mode setting comes when a bar carries more such fields.

### 5.3 How the settings are used

- **Storage is always UTC and holds every imported row.** No setting changes a tick file or a 1-minute bar file. A 1-minute bar is a whole UTC minute, and every offset is a multiple of 15 minutes, so the stored bars fit any market time zone.
- **Filtering is applied when a chart reads bars.** Rows outside the chosen sessions stay in the store and come back when the setting changes. Today's weekly bars already follow ISO weeks, which start on Monday (`getISOWeek` in `src/features/charts/chartDataUtils.ts`), so the default changes no existing chart.
- **Anchoring:** a day is cut into segments at the day start and at the start and end of each session that is set. An intraday bar is anchored at the start of its segment and never crosses into the next one. With no session set, bars are anchored at the day start.
- **The built daily file** of an intraday-only symbol (§4.1) follows "Daily bars use" and the market time zone, and is rebuilt when either changes.
- **Sessions on special dates** (a session on a holiday, a shortened day) are not known to the core. With "Show 24 hours" they are always visible. A plugin's calendar can mark them later (§1.1).
- **Limit of the first version (D9):** a market has one fixed offset from UTC. For a market that changes its clock in summer, the user changes the offset, and older bars are then shown an hour off. Correct handling needs a time-zone table, which would be a new dependency. The setting is stored as text, so a zone name can replace the offset later without a format change.

## 6. Time frames

### 6.1 The model

A time frame is a count and a unit:

```
{ count: positive whole number, unit: tick | second | minute | hour | day | week | month | quarter | year | range }
```

- Today's `D`, `W`, `M`, `Q` and `Y` become 1 day, 1 week, 1 month, 1 quarter and 1 year. Saved workspaces, layouts, drawings and settings that hold these letters keep loading unchanged.
- Text form, for typing and saving: `100t`, `1s`, `30s`, `1m`, `7m`, `2h`, `1D`, `3D`, `2W`, `1M`, `10r`. The lower-case `m` is minutes and the upper-case `M` is months.
- Limits: 1 to 10,000 ticks; 1 to 3,599 seconds; 1 to 1,439 minutes; 1 to 23 hours; 1 to 365 days; 1 to 52 weeks; 1 to 12 months; 1 to 10,000 ranges.

### 6.2 How bars are built

| Unit | Built from | Bar starts |
|------|-----------|------------|
| tick | Ticks | Every `count` trades, counted from the day start, so the same bars appear wherever the chart begins loading |
| second | Ticks | The start of the segment (§5.3), then every `count` seconds |
| minute, hour | 1-minute bars | The start of the segment, then every `count` minutes or hours |
| day and higher | The daily file | As today for 1 day, week, month, quarter and year. Several days, weeks or months are counted from the first trading day of each calendar year (D6) |
| range | Ticks | When the bar before it is complete. A bar is complete when its high minus its low reaches `count` times the symbol's price step |

- The last bar of a segment can be shorter. Example: with a day session of 09:15 to 15:30 set, as the BANKNIFTY sample trades, 60-minute bars run 09:15, 10:15, 11:15, 12:15, 13:15, 14:15 and 15:15 to 15:30. With no session set, as for the BTCUSD sample, they run 00:00, 01:00 and so on from the day start.
- A bar's time is its start unless "Bar time shows" is set to the end (§5.2).
- Bar prices are open = first trade, high, low, close = last trade; volume is the sum of sizes; trade count is the number of trades. The result is the same on every run and on every platform.
- **Range bars** need a price step for the symbol. The time frame menu suggests the most common price change of the newest stored day of trades (0.5 in the BTCUSD sample) and the user confirms or types it; phase I8 moved the suggestion from the import dialog to the menu, so that symbols imported earlier get it too. Phase I8 fixed the rule for a trade that jumps more than one range with golden tests: the trade completes the bar it joins, which is then taller than the range, and no bar is made for prices that never traded. Range bars are counted from the first trade of each trading day, as tick bars are. The rule and its hand-checked table are in the [phase I8 record](../changes/2026-12-19_IEOD_I8_RANGE_BARS.md).
- The model can take further units later, such as volume bars, without a format change.

### 6.3 Choosing a time frame in the app

The chooser follows TradingView's layout, which the owner sent:

- **Toolbar:** the chart header shows the favourite time frames as buttons, and one menu button beside them. A new install has D, W, M, Q and Y as favourites, so the header looks as it does today (D11).
- **Menu:** "Add custom interval..." at the top, then groups that can be folded:

| Group | Entries |
|-------|---------|
| Ticks | 1, 10, 100, 1000 ticks |
| Seconds | 1, 5, 10, 15, 30, 45 seconds |
| Minutes | 1, 2, 3, 5, 10, 15, 30, 45 minutes |
| Hours | 1, 2, 3, 4 hours |
| Days | 1 day, 1 week, 1 month, 3 months, 6 months, 12 months |
| Ranges | 1, 10, 100, 1000 ranges |

- **Favourites:** every entry has a star. A starred entry becomes a toolbar button; removing the star removes the button.
- **Add custom interval:** a number and a unit (ticks, seconds, minutes, hours, days, weeks, months, ranges), within the limits of §6.1. The new entry joins its group, can be starred, and can be removed again.
- "3 months" is today's `Q` and "12 months" is today's `Y`. Existing shortcuts keep working for D, W, M, Q and Y.
- An entry finer than the symbol's stored data is shown as unavailable, with the reason ("BANKNIFTY has 1-minute bars; 30 seconds needs ticks").
- The Ranges group appears when range bars are built (I8). Since phase I8 it also holds the symbol's price step.

## 7. Bad ticks (D3)

- The tick store keeps every imported trade unchanged.
- When bars are built, a trade is left out of the bar's open, high, low and close when its price is more than the threshold away from the last accepted trade and one of the next five trades is back within the threshold of that last accepted trade. Its size still counts in volume, and the bar is flagged.
- The threshold is one database setting, 1% by default. On the BTCUSD sample 1% leaves out 13 of 6,929,012 trades; 0.5% leaves out 21 and 2% leaves out 8.
- The filter works on one UTC day at a time (fixed in phase I4): the first trade of a day is always accepted and the look ahead stops at the end of the day. So a day's bars depend on that day's trades only, and importing another day never changes them. The sample counts above are the same under this rule.
- A minute whose every trade is left out has no bar.
- The setting used is recorded with every built 1-minute partition. Changing it rebuilds the bars from ticks. Switching the filter off shows every tick in the bars. It is stored as `off` or as a threshold in basis points (`100bp` is 1%) under the settings key `intraday.spikeFilter.v1`.
- The setting is changed in File > Intraday Settings, under "Bad ticks (spike filter)": On or Off and a threshold in percent, with "Save and rebuild bars". A chart says how many trades the filter left out of the prices of its loaded bars.
- A real fast move is not filtered, because the trades after it do not return to the old price.

## 8. CSV import

### 8.1 Tick files

- Columns, by header name: symbol (`product_symbol`, `symbol`, `ticker`; optional when the dialog names the symbol), `price`, `size` (or `quantity`, `volume`), time as one column (`timestamp`) or as `date` and `time`, and an optional side (`buyer_role` with `maker` / `taker`, or `side` with `buy` / `sell`).
- Time accepts `YYYY-MM-DD HH:MM:SS` with zero to six decimals of a second.
- **The time zone of the file is chosen in the dialog** (UTC, the PC's local time, or a typed offset). The importer does not guess it. When the database or exchange name has no market time zone yet, it takes this one, and the import report says so (§5.2).
- The file is read as a stream. A 364 MB file is never held in memory.
- The preview shows the first 100 rows as they will be stored, with times in both the file's zone and the chart clock, before anything is written.

### 8.2 1-minute bar files

- Columns as in the BANKNIFTY sample: `Ticker`, `Date`, `Time`, `Open`, `High`, `Low`, `Close`, `Volume`, `OpenInterest`; a single `timestamp` column is also accepted. Volume and open interest are optional.
- The time is the start of the bar. A file whose rows are not on whole minutes, or that holds another bar size, is refused with a clear message. Other bar sizes are not imported in the first version. A file is taken for another bar size when no two bars of a symbol anywhere in it are one minute apart and every gap is a multiple of the same number of minutes; the import can be told that such a file is 1-minute data with gaps (phase I4).
- No row is skipped for its time of day (D5). Rows outside the sessions that are set are stored like any other row, and Filtering decides whether a chart shows them.

### 8.3 Rules for both

- A row is rejected and listed in the import report when it cannot be read, its price is zero or negative, its size is negative, or a bar's high is below its low.
- **Importing the same file twice changes nothing.** A tick is the same tick when time, price, size and side are equal. When a file itself holds the same tick more than once, that many copies are kept. A bar is the same bar when symbol and start time are equal; the dialog asks whether a different bar at the same time replaces the stored one or is skipped, as today's CSV import does for duplicate dates.
- Rows that are out of time order are sorted. Rows at the same time keep their file order.
- When a symbol has both ticks and imported 1-minute bars for the same minute, the bar built from ticks is used.
- After the import, the report shows rows read, stored, skipped as duplicates, rejected, the first and last time, and the number of trades the spike filter left out of bars.
- A cancelled or failed import leaves every partition as it was before or fully written. No partition is left half written.
- The details phase I3 fixed for tick files (exact decimals with no rounding, size decimals per symbol, names in capitals, the order of trades at the same microsecond, limits) are listed in the [phase I3 record](../changes/2026-12-18_IEOD_I3_TICK_CSV_IMPORT.md).
- The details phase I4 fixed for 1-minute bars (how the filter runs day by day, what makes a month file current, the columns and limits of the bar import, a minute repeated in one file, and how the built daily file is cut and rounded) are listed in the [phase I4 record](../changes/2026-12-18_IEOD_I4_MINUTE_BARS.md).

## 9. Reading data for a chart

- New versioned commands return bars for one symbol, one time frame and one bounded range, in pages of at most 4,096 bars, following the paged history contract of IPC-01 (`CHART_HISTORY_VERSION` and `MAX_CHART_PAGE_BARS` in `src-tauri-shell/src/database/eod_data.rs`). The backend builds the bars; the renderer never receives raw ticks for a whole range.
- One request reads at most 2,000,000 ticks (64 MB). A request that would need more returns fewer bars and the point to continue from. Phase I5 fixed that a request stops between two trading days, so that no bar is ever built from a part of its records. A trading day whose tick files hold more than 2,000,000 records gets a request of its own and is read in parts: its files pass through memory a part at a time, the bars are built as the trades arrive, and only the bars of the page are kept, so memory stays small and the bars are the ones a read of the whole day gives ([record](../changes/2026-12-19_IEOD_BUSY_DAY_READ.md)). Each page inside such a day reads the day's files again from their start.
- Times cross to the renderer as whole microseconds in a number. They stay exact until the year 2255.
- A page carries the data's finest time frame and whether the spike filter left anything out, so the chart can say so. It also says when a month of 1-minute bars is out of date with its ticks or the stored filter; the chart shows both in a small strip, with a "Rebuild bars" button for the second.
- Phase I5 built this as one command, `get_intraday_history_raw`, with the bridge method `getIntradayHistory`: pages go backward from the newest bar, as the daily history's do, and a bar belongs to a range by its start. The request, the response bytes and every rule it fixed are in the [phase I5 record](../changes/2026-12-18_IEOD_I5_BOUNDED_READS.md).

## 10. What changes in the app, by phase

Each phase is one small pull request into `main`, with its own tests and document updates. No phase adds a dependency. No phase adds code that names a market: sample symbols appear only in test fixtures. Rust changes pass `rustfmt --check` and the focused Rust tests before they are published, as `AGENTS.md` requires.

| Phase | Content | Checks before the next phase |
|-------|---------|------------------------------|
| I1 | File formats of §4 as Rust codecs: write, read, validate, CRC-32. No app behaviour changes | Golden-byte tests on every field; corrupt and cut-off files are refused; `EOD1` tests unchanged |
| I2 | Intraday settings (§5) and the time frame model (§6.1, §6.2) as pure functions in Rust and TypeScript | Bar boundaries with no session set, with a day session, and with a day and a night session that crosses midnight; each Filtering choice; old `D/W/M/Q/Y` values still load |
| I3 | Tick CSV import (§8.1, §8.3) into the tick store, with the import report | A cut of the BTCUSD sample as a fixture; import twice gives identical bytes; cancel leaves no partial file |
| I4 | 1-minute bars built from ticks with the spike filter (§7), 1-minute bar CSV import (§8.2), the built daily file for symbols without one | Exact bars against a hand-checked fixture; a cut of the BANKNIFTY sample; rebuild after a filter change |
| I5 | Bounded read commands and aggregation to any time frame (§9) | Exact bars for tick, second, minute and hour frames; the roadmap's 1 million and 10 million record benchmarks |
| I6 | Chart: intraday time frames, the time frame menu with groups, favourites and "Add custom interval" (§6.3), the Intraday settings dialog (§5), time-of-day axis labels, day and session separators | D, W, M, Q and Y charts unchanged on screen; the owner's check on Windows |
| I7 | Drawings, indicators, layouts, export and scanner behaviour on intraday charts | Drawings keep their bars across time frame changes; indicator values match a reference; the owner's check on Windows |
| I8 | Range bars (§6.2): the per-symbol price step, bars built from ticks, the Ranges group in the menu (D10) | Exact range bars against a hand-checked fixture, including a trade that jumps several ranges; the owner's check on Windows |

About 39 renderer files name the time frame type today. I6 and I7 change them in small groups: the type itself (`src/engine/UnifiedStyleContracts.ts`), the axis and bucket code (`src/engine/ScaleManager.ts`), aggregation (`src/features/charts/chartDataUtils.ts`), the header (`src/components/ChartHeader.tsx`), saved workspaces (`src/features/workspace/workspacePersistence.ts`), the native menu (`src/platform/types.ts`) and shortcuts.

Intraday charts in the first version (D7): prices are shown as imported, with no split or bonus adjustment, whichever plugin supplies the adjustments for daily data. The Scanner, Chart Patterns and alerts keep running on daily data until I7 decides, per feature, what runs on intraday bars. Phase I7 decided: all three stay on daily data, drawings and indicators work on the bars shown, and the table of decisions is in the [phase I7 record](../changes/2026-12-19_IEOD_I7_CHART_TOOLS.md).

## 11. Out of scope

- Live or streaming data, brokers and downloaders (IEOD-03).
- Quote and depth records. The format reserves their record kinds and writes neither.
- Importing 1-second bars (decided by the owner) and bar sizes other than 1 minute.
- Correct summer-time handling for markets whose clocks change (D9); a fixed offset works meanwhile.
- Trading hours, holidays or special sessions supplied by a plugin (§1.1).
- Volume bars and other bar kinds beyond ticks, time and ranges.
- The date-range buttons under TradingView's chart (1D, 5D, 1M and so on). They are visible in the owner's screenshot and are not part of this design.
- Corporate-action adjustment of intraday prices.
- Tick replay.

## 12. Rules this design keeps

- No exchange's trading hours, holidays, time zone or name is built into the core. Hours are settings, and a new database starts with 24 hours and no session.
- `EOD1` files and their byte format are unchanged. No intraday write touches `eod_data/` or `eod_adjusted/` of a symbol that has a daily source.
- SQLite changes are additive: one new table, no change to an existing table.
- No new dependency. Dates and CSV reading use `chrono` and `csv`, which the backend already has.
- No tick or bar is invented, filled in or smoothed. Gaps stay gaps.
- Every intraday write is whole-file and synced; every read is bounded.
- The owner rebuilds the portable Windows build himself after each merged phase that changes the app.
