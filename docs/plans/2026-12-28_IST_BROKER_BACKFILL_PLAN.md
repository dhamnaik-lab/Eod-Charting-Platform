# Past data from the broker (backfill) · plan · 28 December 2026 IST

**Status: reviewed with the owner's words of 28 December, and waits for the yes. Nothing is built.** The owner on 28 December: "Still I am not getting historical data, only current data after login. Must inspect DhamTaHub-X again." And: "All future broker should have same rules."
**Project path:** `E:\TA Projects\EOD Charting Platform`. **Baseline:** `claude/symbols-while-connected`, which stands on drafts #431, #432 and #433.
**Belongs to:** step 6 of the [Broker design](2026-12-25_IST_BROKER_SECTION_DESIGN.md).

**Goal.** After Connect, at any hour, each live symbol has the complete history that its broker gives: 1-minute bars and daily bars. It is stored, and joined with the live prices to one chart. The rules are in the app, so they are the same for every broker.

**Decided by the owner on review:** "I want complete history what broker data API provide … there should be no cap from our side. We store the data." How many bars a chart loads is another thing, and stays a matter of speed. History and live prices are merged.

## 1. What was found

| # | Finding | From |
| --- | --- | --- |
| 1 | **The app never asks for past data.** The Definedge plugin can give it already | Code of both |
| 2 | DhamTaHub-X loads it when a symbol is opened, also after the close: 8,157 minutes in 0.5 seconds | Its `HANDOFF.md` and code |
| 3 | A new symbol gets the whole period there. A known one gets what is missing at the new end, with an overlap of 5 minutes, at the old end, and once between the two | `HubProtocolRouter.DataPlane.cs` |
| 4 | It remembers which period was asked for, so that a holiday is not asked for again | `PersistentBarCacheCoverage.cs` |
| 5 | **The time of a bar is the start of its minute.** This was open until now. In real bars of Definedge that DhamTaHub-X has saved, 103 of 104 days of NIFTY and SENSEX begin at 09:15 (the other one was the special session at 14:20), and none has a normal last minute after 15:29 | Its bar cache, only read |
| 6 | The closing price comes as a bar of its own, mostly between 15:30 and 15:42 | The same |
| 7 | **Definedge's past prices are not clean:** 62,242.8516 instead of 62,242.85. The largest error was 0.0038 | The same |
| 8 | EOD Chart keeps a bar made from ticks before an imported one, also when the feed began in the middle of that minute | `intraday_bar_refresh.rs` |
| 9 | A chart in minutes loads 4,096 bars at a time while the user scrolls back, and at most 250,000. That is about 2.6 years of NSE. The store has no such limit | `chartIntradayBarsService.ts` |
| 10 | Definedge gives daily bars of up to 20 years, **adjusted** for splits and bonuses. Its minutes are as traded. The plugin refuses daily bars today for this reason | Its documents, and `lib.rs` |
| 11 | A symbol without an official daily file gets daily bars built from its minutes. So its daily chart is only as long as these | `intraday_daily_build.rs` |

## 2. The rules, for every broker

1. **When:** after Connect, after a lost connection is back, when a symbol is added to the live watchlist, and when a chart of a symbol of this broker is opened while it is connected. The market can be closed.
2. **What:** 1-minute bars and daily bars. New symbols get the whole period, the newest part first. Known ones get only what is missing: after the last bar, before the first one, and gaps.
3. **How far back:** everything the broker gives, for each of the two. The app sets no limit and has no setting for it. Definedge gives about 150 days of minutes and up to 20 years of days. Another broker says its own numbers.
4. **It is stored for ever** and grows from day to day. After a year there is more than a year of minutes, although Definedge gives only 150 days.
5. **What is there stays.** Imported bars and full minutes from ticks are never replaced. A bar of the broker is used only where there is none, and for a minute in which the feed began, ended or broke off, because its ticks are only a part.
6. **Hours count:** from Monday to Friday, only bars within the hours of Database Settings. Bars of a Saturday or Sunday are kept, because a broker has them only for a special session.
7. **One question at a time,** with a pause between two. Live prices go on, and are never held up by it.
8. **What was asked for is remembered,** so holidays are not asked for again.
9. **A failure is said once** beside the status, and tried again at the next Connect. It never ends the live prices.

### Daily bars

- **They get a place of their own,** beside the built daily files. `eod_data` and `eod_adjusted` are never written, so Bhavcopy, Corporate Actions and their results stay as they are.
- **A symbol with an official daily file shows that one,** as today. A symbol without one shows the broker's daily bars. That is so in a live database, and for futures, options and MCX.
- **The last days come from the minutes:** today's bar moves with the live prices, and joins the broker's days before it.
- **The plugin says whether its daily bars are adjusted,** and the chart names it: "Daily bars of Definedge, adjusted". After a new split, the broker's old bars change. So the app compares the last days at each load, and loads the whole daily history again when they differ.

**What a plugin adds:** its bars, how far back it goes for minutes and for days, whether its days are adjusted, and the pause it needs. A plugin that says nothing gets careful values. One without history works as today.

## 3. What the owner sees

```
 Status         Connected · last price 11:42:07
                Loading past data: 7 of 16 symbols
```

No setting. A chart that is open shows the new bars by itself, and scrolling back shows the older ones.

**Time and space, worked out from finding 2:** 150 days of one symbol take about 3 seconds, 16 symbols about a minute, and 500 symbols about half an hour. 16 symbols need about 60 MB, and 500 about 2 GB. Daily bars are small. The largest watchlist is that of the broker.

## 4. How

| Part | Change |
| --- | --- |
| `crates/eod-plugin-sdk` | `ready` can say how far back minutes and days go, whether days are adjusted, and the pause. The contract stays version 1 |
| `crates/eod-broker-host` | Asks the program that is connected for bars while the prices run, as it now does for the list |
| Definedge plugin 0.5.0 | Its limits (149 days of minutes, 20 years of days, 60 days at a time, 0.35 seconds), its daily bars, and prices rounded to 2 decimals |
| New file in `src-tauri-shell/src/database` | What is missing, the queue, and storing |
| `intraday_daily_build.rs` | The broker's days before those from minutes |
| `intraday_bar_refresh.rs` | Rule 5 for minutes that have only a part of their ticks. **The most delicate part** |
| Two small tables in the database, made at the first use | Which periods were asked for, and which minutes go by the broker's bar |
| `src/features/dataSource` | The progress |

No new library. The present functions for importing bars are used, so a file is always whole.

## 5. Tests

- What is missing: a new symbol, a known one, an older start, a gap, a holiday, a special Sunday.
- The minute of Connect, of Disconnect and of a lost line, also when its month is built again from ticks later.
- Imported bars are the same after a backfill.
- Loading the same period twice changes nothing.
- Daily: an official file comes first; days of the broker join today's bar from minutes; a split changes the old bars, and all are loaded again.
- `eod_data` and `eod_adjusted` are the same, byte for byte.
- The live prices go on during a long answer, and a broker that refuses or hangs does not end them.
- With the simulated Definedge: more than 60 days, "too many requests", prices with four decimals.
- With the owner: one share, one index and one MCX contract beside Definedge's own chart.

## 6. Not part of it

- Ticks of the past. Definedge has them for two sessions. Seconds and Renko in seconds have no older bars.
- Expired contracts. Whether Definedge still gives them is not documented.
- Open interest, and past data without a broker.

## 7. Questions for the owner

An approval takes the recommendations, unless the owner says otherwise.

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Build it before storage, moving charts and Renko? | Yes. A missing minute is a hole in the data |
| 2 | How far back? | **Decided: everything the broker gives,** minutes and days, without a limit of ours |
| 3 | Keep the present bars where both exist? | Yes, but for minutes with only a part of their ticks |
| 4 | A share has both, Bhavcopy and the broker's days. Which one does its daily chart show? | Bhavcopy, as today. The broker's days fill the symbols that have none |
