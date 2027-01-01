# Broker section and broker plugins · design · 25 December 2026 IST

**Status:** approved by the owner on 25 December 2026, with the five recommendations of section 16. Step 1 is merged in [PR #368](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/368) and passes its checks in the application ([change record](../changes/2026-12-25_IST_BUILTIN_SCANNER_GANN_AND_CORE_BOUNDARY.md)). Step 2 is in [PR #377](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/377), merged on `main @ ce793993`, 25 December 2026 ([change record](../changes/2026-12-25_IST_BROKER_PLUGIN_SYSTEM.md)); its app side is in `crates/eod-broker-host`, not in `src-tauri-shell`. Step 3 is merged in [PR #379](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/379) and passes its checks in the application ([change record](../changes/2026-12-25_IST_BROKER_SETTINGS_AND_LOGIN.md)). Step 4 is written on 26 December 2026 and tested with the sample broker; it is merged in [PR #396](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/396), `main @ 18a73ea9`, and passes its checks in the application with the sample broker ([change record](../changes/2026-12-26_IST_BROKER_LIVE_FEED.md), [results](../changes/2026-12-27_IST_BROKER_STEP4_APP_TEST_RESULTS.md)). Its adapter is in `crates/eod-broker-host/src/feed.rs`, and the measurement with 500 and 2,000 symbols is in the change record. **Corrected on 27 December 2026, on the owner's word:** each broker gets a plugin of its own that talks to it directly. DhamTaHub-X is a separate application. A plugin for its API is an optional extra (section 10). The larger plan is the [design of the SDK](2026-12-27_IST_EOD_CHART_SDK_DESIGN.md).
**Baseline:** the code was read at `main @ dcb63197` (PR #364). DhamTaHub-X was read at `4d21049` and was not changed.
**Project path:** `E:\TA Projects\EOD Charting Platform`.

**Goal.** The app gets a built-in Broker section for market data and, later, trading. It contains no broker of its own. Each broker is added as a plugin and has its own switches. Each broker has a plugin of its own that talks to it directly.

## 1. Short answer

- **Settings > Brokers** is new and starts empty and switched off.
- A broker is a folder that the user picks and approves. The app is not rebuilt for it.
- Each broker runs as a small program of its own, beside the app. If it crashes, the charts and the database go on.
- Live prices go into the live feed that already exists: the tick log, the 1-minute bars and the live scan. Official daily prices are never changed by a broker.
- The **Trading API** switch is visible and locked. No order function is built now. It gets its own design, together with the trading terminal.
- The work is seven steps (section 12). Each is built only after the owner's yes.

## 2. What the owner decided on 25 December 2026

| Topic | Decision |
| --- | --- |
| Adjusted `.eod` files | The remaining items are done later. They are not part of this design. |
| Scanner and Gann Price-Time | Built into the app, not plugins. |
| Broker section | Built into the app, for data and for a trading API, each with an on and off switch. |
| Brokers | Each one is added as a plugin. None is there by default. DhamTaHub-X is the example to follow. |
| Trading API | For a trading terminal in the future. |
| First plugin | A direct one, for a real broker. Corrected on 27 December 2026: DhamTaHub-X stood here. It is an optional extra (section 10). |

## 3. What exists today

| Fact | Where |
| --- | --- |
| A contract for live feeds. It has no field for a login or a token. | [live_feed.rs](../../crates/eod-plugin-sdk/src/live_feed.rs) |
| Ticks go to a log first, and about once a minute into the day files and 1-minute bars. They survive a crash of the app. | [change record](../changes/2026-12-22_IST_SCN_PHASE9_LIVE_TICK_LOG.md) |
| One feed runs at a time. The only one is the replay of a stored day. | `start_live_replay` in [live_feed_command.rs](../../src-tauri-shell/src/database/live_feed_command.rs) |
| A live scan of 5 and 15 minute bars, with alerts. It takes up to 5,000 symbols. | [change record](../changes/2026-12-24_IST_SCN_INTRADAY_AND_LIVE_SCAN_CORE.md) |
| A plugin has no way to offer a feed to the app. | `EodBackendPlugin` in [v1.rs](../../crates/eod-plugin-sdk/src/v1.rs) |
| Outside plugins (`.js` packages) can be installed but never run. | [plugin_data.rs](../../src-tauri-shell/src/plugin_data.rs) |
| There is no storage for logins. | no code found |
| Charts read again after each save, not with each price. | [change record](../changes/2026-12-22_IST_SCN_PHASE9_LIVE_TICK_LOG.md) |

DhamTaHub-X already has the user's side of this: add a broker from a folder, approve its fingerprint, and one login form for every broker. It loads its brokers as .NET libraries into its own process. This app is written in Rust and cannot do that safely, so here a broker is a separate program. The plan of 8 December 2026 already kept that form for brokers.

## 4. What you will see

### No broker

```text
Settings > Brokers

  Brokers   [ Off | On ]

  No broker is installed.
  [ Add broker plugin… ]
```

### Adding one

1. Choose **Add broker plugin…** and pick its folder.
2. A window shows the name, version, publisher, what it offers, and its fingerprint. It says that a plugin is a program with the same rights on this PC as you have.
3. Choose **Approve and add**. The files are copied, and the broker is in the list, switched off.

### After adding

```text
  New Broker  1.0.0                          Enabled      [x]
     Login          Key saved                [ Log in… ] [ Forget login ]
     Market data    [ On ]                   [ Use for live prices ]
     Trading API    [ Off ]  locked          Not available in this version
     Symbols        Watchlist: My Scanner (412 of 500 allowed)
     Status         Connected · last price 11:42:07
     [ Connect ]  [ Disconnect ]  [ Remove… ]
```

The status names a problem in plain words, for example "The login has ended" or "8 symbols are not known to this broker", with the list.

## 5. Rules of the switches

**Changed on 28 December 2026, on the owner's word:** the data source belongs to the database, and the switches of rules 1 to 3 are gone ([change record](../changes/2026-12-28_IST_DATABASE_SETTINGS.md)). Approving a plugin allows it, and a database uses it. Rules 4 and 6 stay, and so does "one feed at a time" of rule 5.

1. **Everything starts switched off:** the section, each new broker, and trading.
2. **Section off:** every broker program stops, the live feed ends and its ticks are saved. Logins and settings stay.
3. **Broker off:** the same, for this broker only.
4. **Nothing connects by itself.** Prices start when the user presses **Connect**, also after a restart of the app.
5. **Several brokers can be enabled, but only one gives live prices.** The app runs one feed at a time today, and that stays. A replay and a broker cannot run together.
6. **Data and trading are separate.** Later, prices can come from one broker and orders can go to another.
7. Changes in this section apply at once, without **Save Changes**.

## 6. How a broker plugin works

### The folder

```json
{
  "id": "newbroker",
  "name": "New Broker",
  "version": "1.0.0",
  "publisher": "dhamnaik-lab",
  "contractVersion": 1,
  "program": { "windows": "eod-broker-newbroker.exe" },
  "offers": ["symbols", "livePrices", "history"]
}
```

The file is called `broker.json`, as in DhamTaHub-X. A broker folder of DhamTaHub-X itself has `assembly` instead of `program`. The app refuses it and says why.

### Installing and starting

- A fingerprint (SHA-256) is made over the name and content of every file. It is checked again before each start. If a file has changed, the broker is switched off until it is approved again.
- Links in the folder are refused, and so is a program outside it. The number and size of files are limited.
- Installed brokers are kept in the app's local data folder of this Windows user, not in `Documents` and not in a database.
- The program starts without a window and ends with the app, also when the app is killed.

### Messages

The app and the program talk over the program's own input and output, one line of JSON for each message. No network port is opened, so no other program can listen or send.

| From the app | From the broker |
| --- | --- |
| `hello`, with the contract version | `ready`, with login fields and limits |
| `login`, `logout` | `loginState`, `ask` (for example a one-time password), `openBrowser`, `saveSecret` |
| `findSymbols`, with exchange and symbol | `symbols`, each one known or not known |
| `startPrices`, `stopPrices` | `prices` (up to 4,096 in one message), `alive`, `connected`, `disconnected`, `removed` |
| `history`, with symbol, bar size and period | `bars` |
| `stop` | `log`, `failed` with a reason |

- **There is no message for an order.** Version 1 of the contract cannot carry one.
- A message type that is not known is written to the log and left out. A line that is no valid message counts as a fault, and too many faults stop the broker.
- Prices cross as text, such as `"1234.05"`, so none is rounded on the way.
- Every price has the exchange's own time. The plugin never fills in the time of the PC.

### When something goes wrong

| Problem | What the app does |
| --- | --- |
| The program does not answer | Tells the user after 10 seconds and stops it |
| The connection or the program ends | Records a gap, and tries again after 5, 15, 30 and 60 seconds |
| 5 failures within 10 minutes | Stops trying and asks the user to connect |
| The login has ended | Does not try again. Asks the user to log in |
| The app cannot keep up | The feed waits, as today. The broker's program says how many prices it left out |

The plugin does not reconnect to its broker by itself. It reports the break, and the app decides.

## 7. Login safety

- The plugin names the fields it needs, and the app draws the form. So all brokers have the same login window.
- On Windows, saved logins are encrypted for the signed-in Windows user (Windows data protection). Each broker has its own file and gets only its own login.
- On Linux and macOS, a login is not saved at first. The app asks for it again after each start.
- A login is passed only over the program's input. It is never on a command line, in a database, in the app settings or in a log.
- **Limit:** the approval shows *which* program runs, not that it is safe. A bad plugin could misuse the login it gets. Add only plugins you made or trust, and use a read-only login where the broker has one.

## 8. Market data

### Symbols

- The user picks one watchlist. Its symbols are the live symbols, up to the broker's limit.
- The plugin gets the app's own exchange and symbol, such as `NSE` and `RELIANCE`, and answers with an exact match or "not known". **It never takes a similar name.** The app itself still names no market.
- More symbols than allowed: the app says how many fit, and does not start until the user picks fewer.

### Prices and volume

- Broker prices are snapshots, not every single trade. The high and low of a minute can therefore differ a little from official bars.
- Brokers send the day's total volume. The existing `RunningTotalsV1` turns it into the volume of each step.
- An index has no volume, and some brokers send none for shares. Then the rules for volume spike and VWAP cannot work, and the status says "no volume".

### Where it is stored

- Under the same names as the daily prices, so `NSE:RELIANCE` has its intraday bars beside its daily chart.
- Only in the intraday store. A broker never writes to `eod_data` or `eod_adjusted`. A symbol with official daily prices gets its new daily bar from Bhavcopy, as today.
- Intraday prices are not adjusted for splits and bonuses, as today.

### Gaps and history

Bars of the broker's 1-minute history fill:

1. the time from the start of the trading day until **Connect**,
2. the time of a lost connection,
3. the time between closing the app and the next start on the same day.

**This needs one new rule.** Today, a minute that has ticks keeps the bar built from them, also when an import has another bar for it. A minute in which the feed started or broke off has only a part of its ticks, so its bar would stay wrong. For such a minute, the bar from the history must win, also when the month is later built again from its ticks. This is the most delicate part of the work, and gets its own tests in step 6.

## 9. Trading API

**Now:** the switch is there, off and locked, with the text "Not available in this version". If a plugin says that it offers trading, the app shows that and does nothing with it.

**Why not more now:** an order contract that is made before the terminal would be a guess, and orders need more safety than prices. The later design has to settle at least:

- paper trading first, with the same screens
- a confirmation for each order, and a clear mark for real money
- a largest order size, a daily loss limit and a kill switch
- what happens when the connection breaks after an order was sent. It is never sent again by itself.
- a record of every order and answer
- a separate login and a separate approval for trading
- the exchange and broker rules for orders through an API, such as a fixed internet address. They must be read at the source then.

Real orders will need the plugin of a broker, and a later version of the messages.

## 10. The plugins: one for each broker

**Decided by the owner on 27 December 2026,** after two misunderstandings in this text. EOD Chart is standalone: the direct plugins are the main way, and the app never needs another application. DhamTaHub-X is a separate application, and an example of a broker plugin system. A plugin that takes prices from its API is an optional extra. The larger plan is the [design of the SDK](2026-12-27_IST_EOD_CHART_SDK_DESIGN.md).

- **Each broker gets a plugin of its own** that talks to it directly. No other application is needed for that.
- **DhamTaHub-X as an optional extra.** The owner made its API so that several applications on this PC share one login. Its plugin gives this app the prices of the broker that is chosen there. Then AmiBroker and this app can both be live with one login. It gives data only, and DhamTaHub-X has to be open for it. It is [written](../changes/2026-12-27_IST_DHAMTAHUB_X_PLUGIN.md) and not tested with the real DhamTaHub-X yet.
- **Anyone can add a broker later,** also one that is new on the market, without a change of the app. The guide is [Add a broker](../ADD_A_BROKER.md), with a starter plugin, a kit for what is the same everywhere, and a checking tool ([change record](../changes/2026-12-27_IST_BROKER_GUIDE_AND_STARTER_KIT.md)).
- Each real plugin is work of its own, with its own yes from the owner, its own login and its own trading day of tests.

### Order

| Plugin | Live symbols | Note |
| --- | --- | --- |
| **Definedge** (first, [built](../changes/2026-12-28_IST_DEFINEDGE_PLUGIN.md) on 28 December 2026; [login and live prices work](../changes/2026-12-28_IST_DEFINEDGE_LIVE_TEST.md)) | 500 | One API login and one live connection for each user. 1-minute history of about 150 days |
| Dhan | 5,000 | Needs its Data API, ₹499 a month |
| FYERS Standard | 100 | Whether it gives history of shares has to be read there |
| Upstox ([plugin](../changes/2027-01-01_IST_UPSTOX_PLUGIN.md) written on 1 January 2027, not yet tried with a real login) | 2,000 with the volume of the day (mode `full`), or 5,000 without volume | One read-only token for a year, two live connections for each user. 1-minute history since January 2022. Read at Upstox on 1 January 2027 |

The number of live symbols of Definedge is from its [own documents](https://www.definedgesecurities.com/api-docs/docs/websocket), read on 27 December 2026. The rest is from the guide of DhamTaHub-X of 25 December 2026, and has to be read at the broker before each plugin is written.

**Definedge allows one API login and one live connection for each user,** and a new login ends the one before it. While another application needs it, such as DhamTaHub-X for AmiBroker, this app cannot have live prices from Definedge with the same login. The optional plugin for DhamTaHub-X is the way around that.

### To find out

- The live connection of a direct broker probably needs a new library in its plugin. The owner is asked before one is added. The app itself gets none.
- BSE names were compared on 27 December 2026 with the list of Definedge. A BSE share comes through DhamTaHub-X only when no share on NSE and no index has its name, because a request there has no exchange. Details are in the [change record](../changes/2026-12-27_IST_DHAMTAHUB_X_PLUGIN.md).
- History is asked for one symbol after another. With 500 symbols that takes minutes. The live prices do not wait for it.
- The working plugins in DhamTaHub-X for Definedge, Dhan, FYERS and Upstox are examples of how these brokers are used. Their code is .NET and is not taken over.

## 11. Built into the app: Scanner and Gann

On screen, both are built in already. The Scanner is always available, and Gann has its switch in **Settings > General**. Only the code still registers them as plugins.

- Both leave the plugin registry. They look and work as before.
- **The saved Gann setting stays.** Someone who never switched it on must still see it off. The function that reads the setting answers "on" for an id that is not registered, so Gann needs its own default.
- The ids `core-eod-scanner` and `gann-price-time` stay reserved, so that no outside package can take them.
- The files stay in `src/plugins/`. Moving them would change many imports and nothing the user sees.

The plugins are then India Bhavcopy, India Corporate Actions, DNN Trend, and the brokers the user adds.

## 12. Steps

Each step is a pull request of its own, with a backup and a change record.

| Step | What | Main files | Rebuild by the owner |
| --- | --- | --- | --- |
| 1 | Scanner and Gann out of the plugin registry. The watchlist code of the core no longer imports from the Bhavcopy plugin. GitHub checks the version without India plugins. | `src/plugins/registry.ts`, `SettingsDialog.tsx`, `ChartCanvas.tsx`, `watchlistOrchestrationService.ts`, `chartStore.ts`, `rust-cargo-ci.yml` | Yes, small check |
| 2 | The contract, installing, approving, starting and stopping of a broker program, and a sample broker with made-up prices | new `broker.rs` in the SDK, new `crates/eod-broker-host/` | No |
| 3 | **Settings > Brokers**, the login form and the encrypted login | new `src/features/brokers/`, `SettingsDialog.tsx`, `src/platform/` | Yes |
| 4 | A broker as live feed: watchlist, prices, status, live scan. Tested with the sample broker | `live_feed_command.rs`, new adapter in the shell | Yes |
| 5 | The guide, the starter kit and the checking tool, then the brokers with live prices, each one a pull request of its own | `docs/ADD_A_BROKER.md`, new `crates/eod-broker-kit/`, `crates/eod-broker-check/`, `broker-plugins/starter/`, then `broker-plugins/<broker>/` | No. Each plugin is built by itself, then one trading day |
| 6 | History for gaps and for the earlier part of the day | `intraday_bar_import.rs`, `live_tick_join.rs` | Yes |
| 7 | Charts that move with each price | `ChartEngine.ts`, chart runtime | Yes |

Later, each with its own approval: more brokers, and the design of the Trading API with the terminal.

**After the first real broker of step 5** the live scanner works with real prices. Open charts still refresh about once a minute until step 7.

**Builds.** The broker plugin is a separate small program. It is not part of the app's portable build. The build script for it is made in step 2 for the sample broker, uses the shared `target` folder, and needs the owner's approval under BUILD-01.

**Dependencies.** No new library is expected. The Windows parts need more functions of the `windows` library that the app already uses. If a step turns out to need a new library, the owner is asked first.

## 13. What does not change

- Bhavcopy, Corporate Actions and their three steps, and raw `.eod` files.
- The daily adjusted store, and the items that are parked there.
- Tick import, replay and the scan rules.
- Outside `.js` plugins still do not run.
- DhamTaHub-X. It is a separate application. If the optional plugin needs something there, that is separate work with its own yes.
- With **Brokers** switched off, the app works as it does today.

## 14. Risks

| Risk | Answer |
| --- | --- |
| A broker program is unsafe | Approval, fingerprint, only its own login, and the warning in section 7. It is no protection against a bad program. |
| Wrong symbol, wrong prices | Exact match only. Names that are not known are listed. |
| Wrong bar at a start or a gap | The new rule and its tests in step 6. Built on 29 December 2026. Minutes that were saved before can be incomplete. |
| Wrong volume after a restart | The first total of a session gives no volume, because what traded before is not known. |
| Many symbols slow the app | The feed waits and loses nothing. Measured with the sample broker at 500 and 2,000 symbols before step 5. |
| A virus scanner stops the program | The app names the file and the reason. The program is not signed. |
| Disk use grows | Ticks are kept until they are deleted. The status shows the size, and the section "Stored intraday data of a symbol" deletes them. |

## 15. Checks

**Automated, in each step:** typecheck, the tests of the changed parts, `rustfmt --check`, and the GitHub checks. New tests cover:

- a changed file, a link, a wrong version and an unknown message are refused
- a program that is silent, crashes or sends rubbish does not harm the app
- no login text is in the log, the settings or the database
- the same prices give the same bars as an import of the same ticks
- a gap and a restart lose no stored tick and count none twice
- raw and adjusted daily files stay byte for byte the same

**In the application, on a copy of the database:**

1. With no broker, the section is empty and nothing else has changed.
2. Add the sample broker, approve it, log in, connect, and see a live scan.
3. End its program in the Task Manager. The app goes on, and connects again.
4. Change one of its files. The app refuses to start it.
5. Switch **Brokers** off. No broker program is left in the Task Manager.
6. For each real broker: add it with a small watchlist on a trading day, and compare prices and 5-minute bars with the broker's own chart.
7. Switch the network off for one minute, and on again. The status shows the gap. After about two minutes the app stops trying, and the user chooses **Connect**.

## 16. What the owner is asked to decide

An approval of this design takes the recommendations, unless the owner says otherwise.

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Does each broker run as a separate program? | Yes. A crash stays outside the app, and no rebuild is needed. |
| 2 | Where do the live symbols come from? | One watchlist that the user picks. |
| 3 | Under which names are live prices stored? | The same as the daily prices, such as `NSE:RELIANCE`. |
| 4 | Is the login saved? | Yes on Windows, encrypted. |
| 5 | Does a broker connect when the app starts? | No. The user presses **Connect**. |

**Next step:** the [plan for trading hours, what is kept, and charts that move](2026-12-28_IST_LIVE_PRICES_HOURS_STORAGE_CHARTS_PLAN.md), which contained step 7. Step 6, loading missing bars from the broker, is [built](../changes/2026-12-29_IST_BROKER_BACKFILL.md) and was seen with the real account on 29 December. Both are merged in [PR #435](https://github.com/dhamnaik-lab/TickAnvil/pull/435). Step 5 is built and merged: Definedge.
