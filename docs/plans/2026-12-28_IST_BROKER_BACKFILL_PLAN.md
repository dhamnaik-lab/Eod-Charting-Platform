# Past data from the broker (backfill) · plan · 28 December 2026 IST

**Status: written for the owner's yes. Nothing is built.** The owner on 28 December: "Still I am not getting historical data, only current data after login. Must inspect DhamTaHub-X again." And: "All future broker should have same rules."
**Project path:** `E:\TA Projects\EOD Charting Platform`. **Baseline:** `claude/symbols-while-connected`, which stands on drafts #431, #432 and #433.
**Belongs to:** step 6 of the [Broker design](2026-12-25_IST_BROKER_SECTION_DESIGN.md).

**Goal.** After Connect, at any hour, each live symbol has its past 1-minute bars, and missing minutes are filled. The rules are in the app, so they are the same for every broker.

## 1. What was found

| # | Finding | From |
| --- | --- | --- |
| 1 | **The app never asks for past data.** The Definedge plugin can give it since version 0.2.0 | Code of both |
| 2 | DhamTaHub-X loads it when a symbol is opened, also after the close: 8,157 minutes in 0.5 seconds | Its `HANDOFF.md` and code |
| 3 | A new symbol gets the whole period there. A known one gets what is missing at the new end, with an overlap of 5 minutes, at the old end, and once between the two | `HubProtocolRouter.DataPlane.cs` |
| 4 | It remembers which period was asked for, so that a holiday is not asked for again | `PersistentBarCacheCoverage.cs` |
| 5 | **The time of a bar is the start of its minute.** This was open until now. In real bars of Definedge that DhamTaHub-X has saved, 103 of 104 days of NIFTY and SENSEX begin at 09:15 (the other one was the special session at 14:20), and none has a normal last minute after 15:29 | Its bar cache, only read |
| 6 | The closing price comes as a bar of its own, mostly between 15:30 and 15:42 | The same |
| 7 | **Definedge's past prices are not clean:** 62,242.8516 instead of 62,242.85. The largest error was 0.0038 | The same |
| 8 | EOD Chart keeps a bar made from ticks before an imported one, also when the feed began in the middle of that minute | `intraday_bar_refresh.rs` |

## 2. The rules, for every broker

1. **When:** after Connect, after a lost connection is back, when a symbol is added to the live watchlist, and when a chart of a symbol of this broker is opened while it is connected. The market can be closed.
2. **What:** 1-minute bars. New symbols get the whole period, the newest part first. Known ones get only what is missing: after the last bar, before the first one, and gaps.
3. **How far back:** as far as the broker gives, unless the user chooses less. Definedge gives about 150 days.
4. **What is there stays.** Imported bars and full minutes from ticks are never replaced. A bar of the broker is used only where there is none, and for a minute in which the feed began, ended or broke off, because its ticks are only a part.
5. **Hours count:** from Monday to Friday, only bars within the hours of Database Settings. Bars of a Saturday or Sunday are kept, because a broker has them only for a special session.
6. **One question at a time,** with a pause between two. Live prices go on, and are never held up by it.
7. **What was asked for is remembered,** so holidays are not asked for again.
8. **A failure is said once** beside the status, and tried again at the next Connect. It never ends the live prices.
9. Daily prices stay with Bhavcopy. Nothing is written into the daily files.

**What a plugin adds:** its bars, how many days it gives, and the pause it needs. A plugin that says nothing gets careful values. One without history works as today.

## 3. What the owner sees

```
 Past data      [ As much as the broker gives v ]
 Status         Connected · last price 11:42:07
                Loading past data: 7 of 16 symbols
```

One setting, with the choices: as much as the broker gives, 30 days, 5 days, none. A chart that is open shows the new bars by itself.

**Time and space, worked out from finding 2:** 150 days of one symbol take about 3 seconds, 16 symbols about a minute, and 500 symbols about half an hour. 16 symbols need about 60 MB.

## 4. How

| Part | Change |
| --- | --- |
| `crates/eod-plugin-sdk` | `ready` can say how many days of minutes there are, and the pause. The contract stays version 1 |
| `crates/eod-broker-host` | Asks the program that is connected for bars while the prices run, as it now does for the list |
| Definedge plugin 0.5.0 | Its limits (149 days, 60 days at a time, 0.35 seconds), and prices rounded to 2 decimals |
| New file in `src-tauri-shell/src/database` | What is missing, the queue, and storing |
| `intraday_bar_refresh.rs` | Rule 4 for minutes that have only a part of their ticks. **The most delicate part** |
| Two small tables in the database, made at the first use | Which periods were asked for, and which minutes go by the broker's bar |
| `src/features/dataSource` | The setting and the progress |

No new library. The present functions for importing bars are used, so a file is always whole.

## 5. Tests

- What is missing: a new symbol, a known one, an older start, a gap, a holiday, a special Sunday.
- The minute of Connect, of Disconnect and of a lost line, also when its month is built again from ticks later.
- Imported bars are the same after a backfill.
- Loading the same period twice changes nothing.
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
| 2 | How far back at first? | As much as the broker gives |
| 3 | Keep the present bars where both exist? | Yes, but for minutes with only a part of their ticks |
