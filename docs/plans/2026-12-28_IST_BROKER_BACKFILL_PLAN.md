# Past data from the broker (backfill) · plan · 28 December 2026 IST

**Status: approved by the owner on 28 December ("Yes, build it"), after a comparison with the three DhamTaHub documents (section 8). Built and merged in [PR #435](https://github.com/dhamnaik-lab/TickAnvil/pull/435), see the [record](../changes/2026-12-29_IST_BROKER_BACKFILL.md). Seen with the real account on 29 December. A future gets only its own past since plugin 0.5.1; options were not compared yet.** The owner on 28 December: "Still I am not getting historical data, only current data after login. Must inspect DhamTaHub-X again." And: "All future broker should have same rules."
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
| 7 | **Definedge's past prices are not clean:** such as 12,345.8516 for 12,345.85 (made-up numbers). The largest error was 0.0038 | The same |
| 8 | EOD Chart keeps a bar made from ticks before an imported one, also when the feed began in the middle of that minute | `intraday_bar_refresh.rs` |
| 9 | A chart in minutes loads 4,096 bars at a time while the user scrolls back, and at most 250,000. That is about 2.6 years of NSE. The store has no such limit | `chartIntradayBarsService.ts` |
| 10 | Definedge gives daily bars of up to 20 years, **adjusted** for splits and bonuses. Its minutes are as traded. The plugin refuses daily bars today for this reason | Its documents, and `lib.rs` |
| 11 | A symbol without an official daily file gets daily bars built from its minutes. So its daily chart is only as long as these | `intraday_daily_build.rs` |
| 12 | The daily file built from minutes is also read by the daily scanner and the backtester | `adjusted_eod.rs`, `backtester` |
| 13 | A table of the gaps of the live prices exists already, with a mark for "filled". A broker feed does not fill it yet | `live_tick_join.rs` |
| 14 | A program answers one question after the other. A long one holds up the next, but not the prices | `eod-broker-kit` |
| 15 | With Definedge, real minutes were seen for shares of NSE and for indices only. Real daily bars, futures, options and MCX were not | DhamTaHub-X's bar cache |

## 2. The rules, for every broker

1. **When:** after Connect, after a lost connection is back, when a symbol is added to the live watchlist, and when a chart of a symbol of this broker is opened while it is connected. The market can be closed. Five minutes after Connect, each symbol is looked at once more: the minutes around the connection are finished only then.
2. **What:** 1-minute bars and daily bars. New symbols get the whole period, the newest part first. Known ones get only what is missing: after the last bar, before the first one, and gaps.
3. **How far back:** everything the broker gives, for each of the two and for each kind of instrument. The app sets no limit and has no setting for it. Definedge gives about 150 days of minutes and up to 20 years of days. Another broker says its own numbers.
4. **It is stored for ever** and grows from day to day. After a year there is more than a year of minutes, although Definedge gives only 150 days.
5. **Only finished bars.** A minute is stored when it has been over for 2 minutes, and a day when it is over on the clock of the broker. Until then, it comes from the minutes. Otherwise half a bar would stay for ever, because of rule 6.
6. **What is there stays.** Imported bars and full minutes from ticks are never replaced. A bar of the broker is used only where there is none, and for a minute in which the feed began, ended or broke off, because its ticks are only a part.
7. **Hours count:** from Monday to Friday, only bars within the hours of Database Settings. Bars of a Saturday or Sunday are kept, because a broker has them only for a special session.
8. **One question at a time,** for one symbol and at most 60 days of minutes, with a pause between two. Live prices go on, and are never held up by it.
9. **What was asked for is remembered,** for each broker, so holidays are not asked for again. A gap of the live prices is marked as filled when its bars are there.
10. **A failure is said once** beside the status, and tried again at the next Connect. It never ends the live prices.
11. **No silent replacement.** Only the connected broker of the database is asked. If it has no past data for a symbol, the app says so. It never asks another broker, and never takes the prices of the underlying for a contract.
12. **Expired contracts are not asked for,** unless the plugin says that its broker gives them. What is stored of them stays.
13. **Volume is stored as the broker gives it,** and never converted by a guess. When a plugin says that its past volume counts in another unit than its live volume, the past volume is left out, and the app says so.

### Daily bars

- **They get a place of their own,** beside the built daily files. `eod_data` and `eod_adjusted` are never written, so Bhavcopy, Corporate Actions and their results stay as they are.
- **A symbol with an official daily file shows that one,** as today. A symbol without one shows the broker's daily bars. That is so in a live database, and for futures, options and MCX.
- **The last days come from the minutes:** today's bar moves with the live prices, and joins the broker's days before it.
- **The plugin says whether its daily bars are adjusted,** and the chart names it: "Daily bars of Definedge, adjusted". After a new split, the broker's old bars change. So the app compares the last days at each load, and loads the whole daily history again when they differ.
- **They belong to one broker.** When the database gets another broker, its days are loaded anew, and the two are never mixed. Stored minutes stay.
- **The daily scanner and the backtester see the same days as the chart** (finding 12). So for a symbol without an official file they use the broker's adjusted days.
- With "Daily charts read: always bars built from intraday data", daily bars come from the minutes only, as today.

### What a plugin says

For each kind (share, index, future, call and put), and for an exchange of its own where that differs:

| It says | Definedge 0.5.0 |
| --- | --- |
| How far back minutes go | 149 days. **Since 0.5.1 no limit:** the app asks until nothing older comes |
| How far back days go, and whether they are adjusted | 20 years, adjusted. **Since 0.5.1 no limit, and adjusted only for shares of NSE** |
| Whether it gives expired contracts | No: not proven |
| What its volume counts, live and past: units, lots or not known | Shares: units. Indices: none. Futures, options and MCX: not known |

And once for all: the pause between two questions. The volume of a past bar is always that of this bar, as the contract says already. A kind that is not named has no past data. A plugin that says nothing of all this, but offers history, is asked for minutes only, without a limit (at first it was 30 days). One without history works as today. Codes of a broker stay in its plugin and in the link of the symbol.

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
| `crates/eod-plugin-sdk` | `ready` can say the table of section 2, and the pause. The contract stays version 1 |
| `crates/eod-broker-host` | Asks the program that is connected for bars while the prices run, as it now does for the list |
| Definedge plugin 0.5.0 | Its table and its pause of 0.35 seconds, its daily bars, and past prices rounded to 2 decimals, or to more where the price step of the symbol has more |
| New file in `src-tauri-shell/src/database` | What is missing, the queue, and storing |
| `intraday_daily_build.rs` | The broker's days before those from minutes |
| `intraday_bar_refresh.rs` | Rule 6 for minutes that have only a part of their ticks. **The most delicate part** |
| Two small tables in the database, made at the first use | Which periods were asked for, and which minutes go by the broker's bar |
| The present table of gaps | Gets its marks for "filled" |
| `src/features/dataSource` | The progress |

No new library. The present functions for importing bars are used, so a file is always whole.

## 5. Tests

- What is missing: a new symbol, a known one, an older start, a gap, a holiday, a special Sunday.
- The minute of Connect, of Disconnect and of a lost line, also when its month is built again from ticks later.
- The minute that is still running, and today's daily bar, are not stored.
- An expired contract, and a kind without past data, are not asked for. The app says why.
- A symbol whose stored volumes have decimals is left out, with the reason, and its bars stay as they are.
- Another broker in the same database: its days are loaded anew, and stored minutes stay.
- Imported bars are the same after a backfill.
- Loading the same period twice changes nothing.
- Daily: an official file comes first; days of the broker join today's bar from minutes; a split changes the old bars, and all are loaded again.
- `eod_data` and `eod_adjusted` are the same, byte for byte.
- The live prices go on during a long answer, and a broker that refuses or hangs does not end them.
- With the simulated Definedge: more than 60 days, "too many requests", prices with four decimals.
- With the owner and the real account, beside Definedge's own chart. **Each line counts as not proven until it was seen:** a share of NSE, a share of BSE, an index, a future, an option, a contract of MCX, and daily bars. For MCX, one full minute of live volume is compared with the same past minute.

## 6. Not part of it

- Ticks of the past. Definedge has them for two sessions. Seconds and Renko in seconds have no older bars.
- Expired contracts of Definedge. Whether it still gives them is not documented.
- Adjusted minutes. After a split, a chart in minutes shows the jump, as with imported minutes.
- Open interest, and past data without a broker.

## 7. Questions for the owner

An approval takes the recommendations, unless the owner says otherwise.

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Build it before storage, moving charts and Renko? | Yes. A missing minute is a hole in the data |
| 2 | How far back? | **Decided: everything the broker gives,** minutes and days, without a limit of ours |
| 3 | Keep the present bars where both exist? | Yes, but for minutes with only a part of their ticks |
| 4 | A share has both, Bhavcopy and the broker's days. Which one does its daily chart show? | Bhavcopy, as today. The broker's days fill the symbols that have none |

## 8. What the documents of DhamTaHub changed

Read on 28 December: `BROKER_INTEGRATION_CHECKLIST.md`, `BROKER_PLUGIN_ARCHITECTURE.md` and `BROKER_PLUGIN_DEVELOPER_GUIDE.md`. They describe DhamTaHub. Its plugins as `.dll` files were only a design, and are not taken over.

| Their point | Before | Now |
| --- | --- | --- |
| History for each kind of instrument | One answer for a whole broker | The table of section 2 |
| Expired contracts are not proven | Only left out of the plan | Rule 12, and the plugin has to say it |
| No silent replacement | Not said | Rule 11 |
| The unit of the volume | Not said | Rule 13, and a comparison for MCX |
| Neutral names | Already so | Said in section 2 |
| Nothing works before a real test | Three kinds | Seven lines, each not proven until seen |

Found in our own code at the same time: only finished bars (rule 5), days of one broker only, the scanner and the backtester, the present table of gaps, and stored volumes with decimals.
