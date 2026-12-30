# Live prices: trading hours, what is kept, and charts that move · plan · 28 December 2026 IST

**Status: all steps that are built are merged** (steps 1 and 5 in [PR #435](https://github.com/dhamnaik-lab/TickAnvil/pull/435), Renko in [PR #449](https://github.com/dhamnaik-lab/TickAnvil/pull/449)). **Step 1 is built,** on the owner's word ([record](../changes/2026-12-28_IST_LIVE_TRADING_HOURS.md)) and in the owner's builds since `20261228.161420`. What is left there is a look at the count of prices left out after 15:45. **Step 5, charts that move, is built** ([record](../changes/2026-12-29_IST_CHARTS_MOVE_WITH_EACH_PRICE.md)), also for daily and longer charts, on the owner's word. The folder of 1-second bars is there for the [past seconds of a broker](../changes/2026-12-29_IST_PAST_SECONDS.md); live prices stay ticks, because step 2 is cancelled (section 4). Each further step of section 7 needs its own yes.
**Project path:** `E:\TA Projects\EOD Charting Platform`. **Baseline:** `main @ 0650c5c8`.
**Belongs to:** the [Broker design](2026-12-25_IST_BROKER_SECTION_DESIGN.md). It comes before step 6 there (backfill) and contains step 7 (charts that move). Where this plan and the [intraday design](2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md) differ about stored 1-second bars, this plan is the newer one.

**Goal.** The app saves only real market prices, keeps as much detail as the user wants, and shows each price on the chart at once, also as Renko.

## 1. Decided with the owner on 28 December 2026

- **The live feed always uses every price the broker sends.** "1 second" and "1 minute" are only about what is kept.
- **If a broker has 1-second data, it is stored as it comes.** If it has only ticks, 1-second bars are made from them. Finer data is never made from coarser data.
- **Renko is never stored.** It is always calculated from prices.
- **Renko bricks continue from one day to the next,** as in the owner's AmiBroker, and sit at fixed levels (section 6).
- The choice is made for each database, when a broker is chosen.
- **Changed on 29 December: the app deletes no price data.** Every database keeps every tick, and its 1-second and 1-minute bars, for ever. Before, the owner's scalping database was to keep 1-second bars for 30 days instead of ticks.
- Prices after the market has closed must not get into the database again. That was the worst experience with AmiBroker and DhamTaHub.

## 2. What was found

Measured on 28 December in the owner's live feed of Definedge (10 symbols, 13:12 to 14:25) and read in the code. The database was only read.

| # | Finding | What follows |
| --- | --- | --- |
| 1 | **Nothing keeps prices out after the close.** Every changed price is saved | Section 3 |
| 2 | **The market does not end at 15:30 any more.** Since 3 August 2026 there is a closing auction. By reports it is from 15:30 to 15:40 since 7 December, and NSE's own page has futures and options until 15:45 | A stop at 15:30 would lose the official closing price |
| 3 | The owner's imported data shows it: on 3 August, NIFTY stood at 24,573.35 from 15:15 on and ended at 24,774.30 after the auction | The same |
| 4 | It also has stray bars: BANKNIFTY at 01:39 on 13 November and at 16:18 on 20 November, NIFTY at 12:35 on Saturday, 26 September | Hours and weekdays both count |
| 5 | And real special sessions: Friday 1 November 2024 from 18:00, Saturday 1 February 2025, Sunday 1 February 2026, Sunday 8 November 2026 from 14:20 | There must be an easy way to save them |
| 6 | Definedge sends a share about once a second (40 to 70 prices a minute), BANKNIFTY about 200 and NIFTY about 475 times a minute | 1-second bars save space for indices, not for shares |
| 7 | **Open charts are drawn again only about once a minute.** Later that day they stood still for almost 38 minutes: a fault in the saves, [corrected](../changes/2026-12-28_IST_LIVE_SAVES_WITHOUT_PAUSES.md) | Section 5 |
| 8 | One save of these 10 symbols took about 1.7 seconds. If that grows evenly, 500 symbols take about 85 seconds, and the next save would come after about 14 minutes | Step 5, and a measurement in step 2 |
| 9 | Each save reads all ticks of the month again, to build its 1-minute bars. Near the end of a month that is about 270 MB a minute for these 10 symbols, and over 6 GB for 500 shares | Section 4, rule 7 |
| 10 | Renko bricks can disappear or change: section 6 | Section 6 |

### What Definedge sent after 15:30 on 28 December

The feed was connected until about 16:01. Read from the saved ticks of the 10 symbols.

| Time | What came |
| --- | --- |
| 15:31 to 15:39 | NSE shares: up to 174 updates each, all at the price of 15:30 |
| 15:39:41 to 15:39:51 | The closing price of the auction with its volume, for the five NSE shares. TCS of BSE one trade |
| 15:40:04 and 15:42:26 | The last value of NIFTY and BANKNIFTY, and of SENSEX |
| 15:42:27 to 15:49:59 | Nothing |
| 15:50:00 to 15:59:51 | The closing session: 60 updates in 7 symbols, each at one price. For the NSE shares it is the closing price they had already |
| After 16:00 | Nothing until about 16:01, when the feed was connected again |

**One closing price came only after 15:45:** NSE on BSE stood at 2,538.30 at 15:30 and had no price from an auction. From 15:50:00 on it had 2,542.45. An end at 15:45 would leave that out, so shares of BSE are saved until 16:00.

### Space

For a full trading day, worked out from finding 6. "500 shares" is an average share of this list, 500 times.

| Kept as | These 10 symbols | 500 shares | 500 shares in a year |
| --- | --- | --- | --- |
| 1 minute | 0.24 MB | 12 MB | 3 GB |
| 1 second | 10 MB | about 460 MB | about 115 GB |
| Every tick | 13 MB | about 300 MB | about 76 GB |

Drive E: had 26 GB free on 28 December, and 19 GB on 29 December.

## 3. Trading hours: what is saved

**The rule.** A live price is saved and drawn only when its own time, given by the exchange, is

1. of today,
2. on a day from Monday to Friday, and
3. within the trading hours of its exchange.

Every other price is left out and counted. The rule is for live feeds only. An import and a replay save everything, as today.

**The hours come from the broker's plugin,** not from the app: the app knows no market, by its design. Definedge's plugin would say:

| Exchange | Hours | Why |
| --- | --- | --- |
| `NSE`, `NSE_INDEX`, `BSE_INDEX` | 09:15 to 15:45 | Trading until 15:30, the closing auction until 15:40, and some minutes for its result |
| `BSE` | 09:15 to 16:00 | A share without a price from the auction gets its closing price in the closing session, 15:50 to 16:00 |
| `NFO`, `BFO` (later) | 09:15 to 15:45 | |
| `MCX` (later) | Its own, also the evening | To be read at MCX before futures and options are built |

**The user can change them** without a new version of anything, because the exchange has changed its hours more than once this year. They are typed in Database Settings, beside each exchange, and come before those of the plugin. Until the [simpler settings](../changes/2026-12-28_IST_SIMPLER_LIVE_SETTINGS.md) of 28 December they were the sessions of Intraday Settings.

**What the user sees** in Database Settings:

```
 Save prices:    NSE  [09:15] to [15:45]
 Status:         Connected · last price 15:44:58
                 212 prices outside the trading hours were left out.
                 [ Save today's prices anyway ]
```

- **Save today's prices anyway** is for a special session, such as Muhurat or a trading Sunday. It counts from that moment until the end of the day. What came before is fetched later with the backfill.
- The volume of prices that were left out is not added to the next price. So the pre-open auction does not make the bar of 09:15 look larger.
- Without hours from the user or the plugin, everything is saved, as today.
- Prices that are stored already stay. **Filtering** in Intraday Settings hides them.

## 4. What is kept: 1 minute, 1 second or every tick

**Not to be built in this form. The owner on 29 December 2026: "I do not want to delete any data. you know tick data and 1 sec is very precious."** The choices "1 minute" and "1 second" would have deleted ticks, so "Store prices as" is cancelled, with rules 1 to 6. Every database stays on what is called "Every tick" here. **Rule 7, saving faster, deletes nothing and is still open.** If space runs short, data is moved to another drive. The 30 days of the past seconds are gone too ([record](../changes/2026-12-29_IST_PAST_SECONDS.md)). What follows is the plan as it was.

**Today is always kept in full.** So every time frame, also ticks and seconds, works for the running day in every database. The choice says what stays **when the day is over**.

```
 Data source:    [ Definedge            v ]
 Store prices as [ 1 minute             v ]    Today is always kept in full.
```

| Choice | What stays of earlier days |
| --- | --- |
| **1 minute** (proposed for new databases) | 1-minute bars, for ever |
| **1 second** | 1-second bars for 30 days, and 1-minute bars for ever |
| **Every tick** | Every price, and 1-minute bars, for ever |

### Rules

1. **Earlier days are made smaller** when the database is opened or connected on a later day, in the background and never while a feed of that day runs.
2. **Nothing is deleted before its replacement is safe:** the bars are written, read back and compared first, and only then the ticks go. A crash in between costs nothing.
3. **Only days that came from a live feed.** Imported ticks, such as `BTCUSD`, are never touched. A day that has both stays as it is. The app notes for each day where it came from.
4. **The 1-minute bars are exactly those of today.** Making a day smaller changes none.
5. **Databases of today stay on "Every tick"** until the user chooses otherwise.
6. **Changing to a coarser choice asks first,** with the number of days and MB that go, because it cannot be undone. Changing to a finer one counts from that day on.
7. **"Every tick" becomes faster:** a save builds only the days anew whose ticks have changed, not the whole month.

### 1-second bars

- A new folder `intraday/bars_1s`, with one file for each symbol and day, in the form of the present 1-minute files (open, high, low, close, volume).
- A chart in seconds reads ticks where there are some, and 1-second bars for the days before.
- They are **normal bars**. The mark for "high before low" that was talked about is not needed: in 28 comparisons it changed at most 2 of 3,098 bricks.
- For shares of Definedge they need more space than ticks. They are worth it for indices, and for brokers that send much more often.

## 5. Charts that move with each price

- **A chart on screen moves within half a second** after a price has arrived, at most five times a second. **Each price counts** in the open, high, low, close and volume of the bar, also when several come between two drawings.
- A new bar begins with its first price. Without a price there is no bar: nothing is invented.
- The chart stays where the user has scrolled to, as today.
- **Indicators** move with the price while their calculation is quick, and otherwise once a second. Measured on this PC with five indicators: 4 ms for 4,096 bars, 20 ms for 20,000, 100 ms for 100,000.
- The **Watchlist panel** shows live prices once a second.
- Charts in tabs that are not shown do nothing until they are shown. Daily and longer charts, the Scanner and the alerts go on once a minute, as today.

**How.** The screen tells the backend which charts are shown. The backend keeps their newest bars in memory and sends only what has changed. Before **Connect** the bars come from the stored files, from **Connect** on from the feed. So no price is counted twice and none is missing. The drawing replaces only the newest bar, not the whole chart.

**The most important test:** a chart that was live for an hour and the same chart opened anew are the same, bar for bar.

## 6. Renko, live

**Written on 29 December,** with four changes to this section that the owner approved: a wrong price waits, the ATR comes from the whole day before, bricks come from every tick in Rust, and an unfinished brick of a minute stays pale. [Record](../changes/2026-12-29_IST_RENKO_LIVE.md). What follows is the plan as it was.

**What is wrong today,** from the code:

1. Bricks are made from the close of each bar. Moves inside the bar are lost: with 1-second closes, 13 of 28 comparisons with real ticks differed.
2. The close of the unfinished bar already makes a brick. When the price goes back, the brick is gone.
3. With the size **ATR**, which is the default, the size follows the newest bars, and with **Percent** the oldest loaded bar. So all bricks are drawn anew when prices arrive or older ones are loaded.

**What it will do**

- A new price source, **Every price**, in seconds and tick time frames. A brick is there as soon as the price has reached it, and it stays. **Close** and **High/Low** remain; they make a brick only when their bar is finished.
- **The size stays the same for the whole trading day.** Points: as typed. Percent: of the close of the day before. ATR: of the last finished bars before today, or of the first ones of today when there are none.
- **Bricks sit at multiples of their size and continue from one day to the next.** An overnight gap is filled with bricks at the first price of the day. Loading older days then does not change today's bricks: see the test below.
- With Percent and ATR the size can change from day to day. A day with another size goes on from the multiple of its own size that is nearest to the last brick. This is not tested yet and belongs to the tests of step 4.
- One new price adds to the last brick. The bricks before are not calculated again.

**Compared on today's real prices,** 73 minutes, 8 symbols, 28 combinations of symbol and brick size:

| Bricks from | The same as from every tick |
| --- | --- |
| Stored 1-second bars | 26 of 28. The other two are BANKNIFTY with 2 and 3 points: 3,092 instead of 3,098 bricks, and 1,289 instead of 1,291 |
| 1-second closes, as today | 15 of 28 |

So today's chart is exact, and that of an earlier day kept as 1-second bars is nearly always the same.

**Do older days change the bricks of a day?** Tested with the owner's imported 1-minute closes of NIFTY and BANKNIFTY: 50 days each, four sizes in points each (5 to 50, and 10 to 100), and history from 1, 2, 5 or 20 days before, each compared with 60 days before.

| Bricks begin | The same bricks on that day |
| --- | --- |
| At a multiple of their size | 1,600 of 1,600 |
| At the first loaded price, as today by default | 20 of 1,600 |

**The owner's AmiBroker,** only read: fixed size in points, 25 on three charts and 10 on one, from closes, a turn needs two bricks, continued over all loaded days. One difference, by the source code of its plugin: at a turn it draws two bricks, the first beside the last one of the old direction. EOD Chart draws one. To be shown to the owner in step 4.

## 7. Steps

Each is work of its own with a backup, tests, a change record and a yes. The owner rebuilds after steps 1 and 2 together, and after steps 3 and 4 together.

| Step | What | Main files | The owner sees |
| --- | --- | --- | --- |
| 1 | Trading hours. **[Merged](../changes/2026-12-28_IST_LIVE_TRADING_HOURS.md)** | `broker.rs` in the SDK (an extra field, the contract stays version 1), the Definedge plugin 0.3.0, `live_feed_session.rs`, `data_source.rs`, `DatabaseSettingsDialog.tsx` | No price after 15:45, and how many were left out |
| 2 | **Cancelled on 29 December, but for rule 7 of section 4 (a faster save).** What is kept, with 1-second bars. Two pull requests | `intraday_format.rs`, `intraday_bar_refresh.rs`, `intraday_history.rs`, a new file for making days smaller, `intraday_maintenance.rs`, `DatabaseSettingsDialog.tsx` | "Store prices as" |
| 3 | Charts that move. **[Merged](../changes/2026-12-29_IST_CHARTS_MOVE_WITH_EACH_PRICE.md)** | `live_feed_session.rs`, `live_feed_command.rs`, `ChartEngine.ts`, `chartIntradayBarsService.ts`, `ChartCanvas.tsx` | A living chart |
| 4 | Renko, live. **[Merged and tested](../changes/2026-12-29_IST_RENKO_LIVE.md)** | `chartTypeTransformService.ts`, chart settings | Bricks at once, and none that change |
| 5 | Many symbols, if the measurement of step 2 shows the need | `live_feed_session.rs`, `live_tick_join.rs` | A save of 500 symbols well under a minute |

**After it: the backfill,** with a plan of its own. This plan prepares it: the hours say which bars belong to a day, 1-second bars of a broker have a place, and ticks of the last two sessions are made smaller like live ones. Definedge has [about 150 days of 1-minute bars and the last 2 sessions of ticks](https://www.definedgesecurities.com/api-docs/).

The owner decided on 28 December that moving charts come before the backfill, and changed that the same night: the [backfill](../changes/2026-12-29_IST_BROKER_BACKFILL.md) was built first.

**Simpler settings, wanted by the owner on 28 December:** [built](../changes/2026-12-28_IST_SIMPLER_LIVE_SETTINGS.md) and merged in [PR #435](https://github.com/dhamnaik-lab/TickAnvil/pull/435).

- The trading hours are typed in Database Settings, beside each exchange, and not in Intraday Settings.
- One time zone, which the broker fills in, and which the charts use. Before, there were two: the market time zone of a database and the chart clock of the app.

## 8. What does not change

- Daily prices, Bhavcopy, Corporate Actions, and the raw and adjusted price files.
- Imports and replays: every row is saved, at any time of day.
- The live log: each price is written there first, before anything else.
- Nothing connects by itself, one feed at a time, no orders.
- No new library is expected. If one is needed, the owner is asked first.
- A local database gets no new entry and no new table.

## 9. Risks

| Risk | Answer |
| --- | --- |
| The exchange changes its hours | The user types the new ones in Database Settings, at once and without a rebuild |
| Real prices are left out in a special session | They are counted and shown, with a button to save them. The backfill can fetch what is missing |
| Ticks are deleted too early | Rules 2 and 3 of section 4, with tests that stop the app at each point |
| 1-minute bars get lost when their ticks go. Today's code would drop them at the next rebuild | The bars are marked as standing on their own first. This is the most delicate part of step 2 and gets its own tests |
| A price is counted twice or missing on a live chart | One clear border between file and feed, and the test at the end of section 5 |
| A live chart slows the app | At most five drawings a second, only shown charts, and a measurement with 10 charts and 500 symbols |
| An older version of the app opens the database | It shows the 1-minute bars and ignores the new folder |

## 10. To confirm

- **What Definedge sends after 15:30:** read on 28 December, see section 2. The closing session began at 15:50.
- What comes later in the evening, and before 09:15. Not covered on 28 December.
- The hours of MCX, before step 5 of the other plan (futures, options and MCX).

## 11. Questions for the owner

An approval takes the recommendations, unless the owner says otherwise.

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Save shares and indices from 09:15 to 15:45? | **Decided: yes,** because of the closing auction, and shares of BSE until 16:00 |
| 2 | What do new databases with a broker keep? | **Decided on 29 December: everything** |
| 3 | How long are 1-second bars kept? | **Decided on 29 December: for ever.** On 28 December it was 30 days |
| 4 | Does Renko in seconds begin anew each trading day? | **Decided: no,** the bricks continue. The first recommendation was yes, because older days would change the bricks of today. With fixed levels they do not |
| 5 | What comes first, moving charts or the backfill? | **Decided: moving charts.** Changed later on 28 December: the backfill, which is built |
| 6 | Which symbols and brick sizes are used on Renko? | For the tests. In AmiBroker 25 and 10 points; the symbols are open |

## 12. Sources

- [NSE, Market Timings](https://www.nseindia.com/static/market-data/market-timings), read on 28 December 2026: shares until 15:30, closing session 15:40 to 16:00, equity derivatives until 15:45.
- On the closing auction, reports and not the circulars themselves: [Legal Wires on the change of 7 December 2026](https://legal-wires.com/buzz/sebi-closing-auction-session-cas-fo-settlement-dec-2026/), and [BSE's notice of 10 June 2026](https://www.bseindia.com/downloads/UploadDocs/Notices/20260610-41/20260610-41.pdf) on the start of 3 August.
- [Definedge's API documents](https://www.definedgesecurities.com/api-docs/).
- DhamTaHub-X and its AmiBroker plugin, only read. It blocks shares and indices outside 09:15 to 15:30 by default, which is older than the closing auction.
