# Add a broker

Each broker is a plugin of its own: a folder with a small program and a `broker.json` file. EOD Chart does not have to be changed or rebuilt for it. So a broker that is new on the market can be added at any time, if it offers prices to other programs (an API).

**A plugin gives symbols, live prices and history. It cannot place an order:** there is no message for one.

- [For users: add a plugin](#for-users-add-a-plugin)
- [For developers: write one](#for-developers-write-one)
- [Another language than Rust](#another-language-than-rust)
- [Rules for every plugin](#rules-for-every-plugin)
- [What does not work yet](#what-does-not-work-yet)

## For users: add a plugin

1. Get the plugin's folder from someone you trust. **A plugin is a program with your own rights on this PC.** The approval shows which files run, not that they are safe.
2. Open **Settings > Brokers**, choose **Add broker plugin…** and pick the folder.
3. Look at the name, the publisher and the fingerprint, and choose **Approve and add**.
4. Open the database that should get the live prices, and then **Database > Database Settings**.
5. Choose the broker as the **Data source**, pick a watchlist for the **Live symbols**, and choose **Log in…**. With **Symbol Manager…** you search in the broker's list and add symbols, if the plugin gives a list.
6. Choose **Connect**. The status bar names the database that the prices are saved into.

You can add several brokers. Each database has one, or is local. One feed runs at a time.

A new version is added the same way and takes the place of the old one. If a file of a plugin changes in any other way, it does not start until you add it again.

## For developers: write one

You need this repository, Rust, PowerShell 7, and the broker's own API documentation.

### Before you begin

Find these in the broker's documentation. If one of the first three is missing, a plugin is not possible.

| Question | Needed for |
| --- | --- |
| How does a program log in, and how long does the login last? | `log_in` |
| Is there a list of all symbols with their exchange? | `find` |
| Is there a stream of live prices **with the exchange's own time**? | `start_prices` |
| How many symbols at once, and how many connections for each user? | `ready` |
| Does a live price have the total volume of the day? | `ready` |
| When does each exchange trade, with its closing auction? | `ready` |
| Are there 1-minute and daily bars of the past, and how many requests are allowed? | `history` |
| Do the broker's terms allow this use? | You |

### 1. Make the plugin

```powershell
./scripts/New-TickAnvil-BrokerPlugin.ps1 -Id newbroker -Name 'New Broker' -Publisher 'Your name'
```

This copies the [starter](../broker-plugins/starter/src/main.rs) to `broker-plugins/newbroker`. It is a program that starts and answers, and does nothing else yet.

### 2. Fill in the five places

Open `src/main.rs`. The places are marked `TODO 1` to `TODO 5`:

| Place | What it does |
| --- | --- |
| `ready` | Names the login fields and the broker's limits. The app draws the login form |
| `log_in` | Logs in, and keeps a token for the next time |
| `find` | Says whether the broker has a symbol, by its exact name |
| `start_prices` | Connects and hands over the prices |
| `history` | Gives 1-minute and daily bars, and 1-second bars if there are any. Leave it out if there are none |

A sixth, `symbol_list`, is not in the starter. It gives the broker's whole list, so that a user can search in it. See [the list of symbols](#the-list-of-symbols).

Everything that is the same for each broker is in the [kit](../crates/eod-broker-kit/src/lib.rs): reading and writing the messages, their order, long answers in parts, and the end of the program.

**The login**

- `login.typed("user")` is what the user typed, and `login.saved("token")` what was kept.
- `login.ask(...)` asks for something more, such as a one-time password.
- `login.open_page(address, return_to)` opens the broker's login page and waits for the way back. The page has to be `https`, and `return_to` an address on this PC, such as `http://127.0.0.1:4711/back`. Most brokers want that address entered on their website first. Check the `state` value that comes back.
- **The app tries the kept login first, also when the user chooses "Log in…".** So ask the broker whether it still accepts the kept token, and give an error if not. Otherwise the user never gets to the login form.
- `login.keep("token", token)` keeps a value for the next login. The app encrypts it on Windows. On Linux and macOS it is only in the memory.
- **For Connect, the app starts the program anew and logs in with the kept values only.** `login.nothing_typed()` is true then. If they are not enough any more, give an error and do not ask: the app tells the user to log in again. A plugin that keeps nothing cannot be connected.

**Live prices**

- Start a thread that waits for the broker, and hand prices over with `line.prices(...)`. `symbol` is the place in the list that `start_prices` got, from 0.
- `line.connected()` has to come within 10 seconds.
- Call `line.alive()` when the broker gave a sign of life without a price. Never call it from a clock: the app could not see then that the connection hangs.
- When the connection breaks, call `line.disconnected("...")` and end the thread. **Do not connect again.** The app does that, after 5, 15, 30 and 60 seconds.
- When the broker does not accept the login any more, call `line.login_ended("...")`.

#### Trading hours

Name them in `trading_hours` of `ready`: the exchange, and the first and the end minute after midnight on the broker's clock, such as 555 and 945 for 09:15 to 15:45. The app then leaves out live prices of other times, of Saturday and Sunday, and of another day, and counts them.

- Include every session that a real price may come from, such as a closing auction and the minutes for its result.
- An exchange with a break has two entries. An end before the start is on the next day.
- An exchange that is not named has no hours, and every price of it is saved.
- Hours that the user types in Database Settings come before these, on the clock of your `utcOffsetMinutes`. A database without a time zone gets that offset as well.

#### The list of symbols

Say `gives_symbol_list: true` in `ready`, and write `symbol_list`. The Symbol Manager of the app searches in it. The app asks for it once a day at most, without a login, and keeps it on the PC.

- Each symbol has the broker's own **code**, which is there only once, and its **name** for the user. A share or an index has the very `exchange` and `symbol` that `find` knows.
- A future or an option has the symbol of its underlying, its last day (`2026-12-29`), and an option its strike. The app makes the name of a contract from them, such as `NIFTY-29DEC2026-FUT` or `NIFTY-29DEC2026-25000-CE`. **It asks `find`, `start_prices` and `history` for a contract by this name and without a code,** because an exchange can give the code of an old contract to a new one. `BrokerListedV1::app_symbol` makes the name. `lot_size` is how many times the price one lot is worth.
- Leave out what the app did not ask for, and symbols that cannot be told apart by their names.
- **From then on, a symbol can come with a `code`.** Then only the code counts, in `find`, `start_prices` and `history`, because the user can have linked `NSE:BANKNIFTY` to your `Nifty Bank`. A code that is not in your list any more is not known.
- No login should be needed for it, if the broker allows that.

**Prices and times**

- A price is a text, such as `"1234.05"`, so that no digit is lost. If the broker sends whole numbers, use `price_text(123405, 2)`. If it sends a number in JSON, take its text and do not go through `f64`.
- A time is in microseconds, in UTC. If the broker sends Indian time, take away 5 hours 30 minutes.
- **Send the exchange's own time, never the time of the PC.** Leave out a price without a time.
- `DayTotal` means the total volume since the start of the day, not the volume of the last trade.

**The past**

- The app asks for bars by itself after Connect, one question at a time, and stores them. The rules are in the app. A plugin only gives data and says its limits.
- `history` in `ready` has a line for each exchange, and for a kind of its own where that differs: how many days back the minutes and the days go, whether the days are adjusted for splits and bonuses, whether the broker still has expired contracts, and what the volume counts, in the past and live (`units`, `lots` or `notKnown`). **Say only what is proven.** A symbol without a line has no past bars.
- **The app has no limit of its own.** When it is not known how far back the broker goes, name a large number, such as 36,500 days. The app then asks further back until two answers in a row have no bar. Answer a period that the broker refuses for its age with no bars, and not with a problem.
- **A contract may have only its own past.** Some brokers give a series that goes on from one contract to the next under the name of the present one. Compare a contract with its real prices of some weeks ago, and leave out what is of an older one.
- Without any line, the app asks for minutes in this way, and for no days and no seconds.
- **1-second bars** are asked for only when `second_days` is more than 0. The app keeps them for ever, and asks for at most the last 30 days. If the broker has only ticks, make the bars from them in the plugin: the first, highest, lowest and last price of each second, and the sum of what was traded. A second without a trade has no bar. The Definedge plugin does it in [ticks.rs](../broker-plugins/definedge/src/ticks.rs).
- `history_pause_ms` is the pause that the broker wants between two questions. Without it, the app waits a second.
- The time of a bar is its start, and its volume is that of this bar alone.
- One question has at most 60 days of minutes, 3 days of seconds, or all days at once. Answer within 90 seconds.

### 3. Build it

This makes `release/broker-plugins/newbroker` with the program and `broker.json`:

```powershell
./scripts/Build-TickAnvil-BrokerPlugin.ps1 -Name newbroker -Mode Run
```

If you added a library, first let Cargo write it down: `cargo update --workspace --manifest-path broker-plugins/newbroker/Cargo.toml`.

### 4. Check it

Without a login:

```powershell
./scripts/Check-TickAnvil-BrokerPlugin.ps1 -Name newbroker
```

With your login, and with symbols that the broker has. Do this while the market is open:

```powershell
./scripts/Check-TickAnvil-BrokerPlugin.ps1 -Name newbroker -LogIn -Symbols NSE:RELIANCE,NSE:TCS
```

The [checking tool](../crates/eod-broker-check/src/lib.rs) runs the plugin as the app does, and prints `PASS`, `FAIL` or `----` (not checked) for each rule, with the reason. It uses nothing of the app: no database, no saved login. What you type for a secret field is not shown. It keeps your login only in the memory, and does not log out, because that could end your login elsewhere.

**It cannot see whether the prices are the right ones.** Compare a few with the broker's own screen: the price, the time and the day's volume.

### 5. Try it in the app

Use a copy of the database and a small watchlist, on a trading day.

1. Add the plugin as [above](#for-users-add-a-plugin) and connect.
2. Compare the 5-minute bars of two shares with the broker's own chart. Small differences in high and low are normal, because live prices are not every single trade.
3. Switch the network off for a minute. The status names the break, and the app connects again.
4. Choose **Disconnect**. The program is gone from the Task Manager.

### 6. Give it to others

Give them the whole folder from `release/broker-plugins`, never your login. Raise `version` in `broker.json` for each new one. The program is not signed, so Windows or a virus scanner can warn, or delay its first start.

If the plugin belongs into this repository, add its tests to `.github/workflows/rust-cargo-ci.yml`, beside those of the starter.

## Another language than Rust

Any language can be used that gives a real program: on Windows an `.exe`, not a script. Only Rust was tried so far. The program reads one JSON message on each line of its input, and writes one on each line of its output. Everything else has to go to the error output, or nowhere.

```text
app     {"type":"hello","contractVersion":1}
plugin  {"type":"ready","contractVersion":1,"loginFields":[{"name":"key","label":"API key","secret":true}],"loginHelp":"","maxSymbols":500,"heartbeatMs":10000,"utcOffsetMinutes":330,"timePrecisionUs":1000000,"volume":"dayTotal"}
app     {"type":"login","values":{"key":"..."},"saved":{}}
plugin  {"type":"saveSecret","name":"token","value":"..."}
plugin  {"type":"loginState","loggedIn":true}
app     {"type":"findSymbols","requestId":1,"symbols":[{"exchange":"NSE","symbol":"RELIANCE"}]}
plugin  {"type":"symbols","requestId":1,"symbols":[{"exchange":"NSE","symbol":"RELIANCE","known":true}]}
app     {"type":"startPrices","symbols":[{"exchange":"NSE","symbol":"RELIANCE"}]}
plugin  {"type":"connected"}
plugin  {"type":"prices","prices":[{"symbol":0,"timeUs":1798429500000000,"price":"1234.05","volume":51200}]}
app     {"type":"stop"}
```

- Write each line out at once, without a buffer that waits.
- End within 3 seconds after `stop`, and also when the input ends: then the app is gone.
- Leave out a message that you do not know. It can be from a later version.
- `volume` in `ready` is `dayTotal` or `none`.
- `ready` can have `"tradingHours":[{"exchange":"NSE","startMinute":555,"endMinute":945}]`. Without it, every live price is saved.
- `ready` can have `"history":[{"exchange":"NSE","minuteDays":149,"dailyDays":7300,"dailyAdjusted":true,"volume":"units","liveVolume":"units"}],"historyPauseMs":350`. The app then sends `{"type":"history","requestId":3,"symbol":{...},"size":"1m","fromUs":...,"toUs":...}`, or `"1d"`, or `"1s"` when the line has `"secondDays":7`. The answer is `bars` with at most 5,000 `bars`, the oldest first, and `"more":true` when another one follows.
- With `"givesSymbolList":true` in `ready`, the app can also send `{"type":"listSymbols","requestId":2,"kinds":["share","index"]}`. The answer is `symbolList` with at most 1,000 `symbols`, and `"more":true` when another one follows. Without it, neither `listSymbols` nor a `code` is sent.

All messages are in [broker.rs](../crates/eod-plugin-sdk/src/broker.rs). The [sample broker](../broker-plugins/sample-broker/src/main.rs) answers each of them without the kit. The checking tool works for every language: use `-Folder` with the plugin's folder.

### `broker.json`

```json
{
  "id": "newbroker",
  "name": "New Broker",
  "version": "1.0.0",
  "publisher": "Your name",
  "contractVersion": 1,
  "program": { "windows": "eod-broker-newbroker.exe" },
  "offers": ["symbols", "livePrices", "history"]
}
```

- `id` has 2 to 32 small letters, digits or hyphens, and starts with a letter. **Never change it later:** the login and the chosen watchlist belong to it.
- `program` can also name one for `linux` and `macos`. It has to be in the folder itself.
- Other fields are refused.

## Rules for every plugin

1. **Exact symbols only.** If the broker does not have the very symbol, say so. A similar one would put wrong prices into the user's database.
2. **No part of a login in a text.** Not in a problem, a note or a file. Keep a token, not a password.
3. **Only the exchange's time.**
4. **Do not connect again by yourself.**
5. **Keep to the broker's limits,** also for the number of requests.
6. **Write files only into the folder the program runs in.** The app gives each broker one of its own. A file beside the program would change the fingerprint, and the plugin would not start any more.

## What does not work yet

- **Orders.** They need a later version of the messages and a design of their own.
- **Contract version 1 is the only one.** A later app that knows version 2 should go on accepting version 1, or every plugin has to be built again.
- **The broker plugins inside DhamTaHub-X do not work here.** They are .NET libraries, and this app needs a program. They are a good example of how a broker's API is used. DhamTaHub-X is a separate application. An optional [plugin for its API](../broker-plugins/dhamtahub-x/src/main.rs) is here.
- **This guide needs the repository.** A package that works without it is planned in the [design of the SDK](plans/2026-12-27_IST_EOD_CHART_SDK_DESIGN.md).
- **Real prices have come from one broker only:** [live prices of Definedge](changes/2026-12-28_IST_DEFINEDGE_LIVE_TEST.md). Its [past prices](changes/2026-12-29_IST_BROKER_BACKFILL.md) were tried with a simulated one. The kit was tried with made-up brokers, and the plugins for DhamTaHub-X ([change record](changes/2026-12-27_IST_DHAMTAHUB_X_PLUGIN.md)) and [Definedge](../broker-plugins/definedge/src/lib.rs) ([change record](changes/2026-12-28_IST_DEFINEDGE_PLUGIN.md)) and [Upstox](../broker-plugins/upstox/src/lib.rs) ([change record](changes/2027-01-01_IST_UPSTOX_PLUGIN.md)) with simulated ones too. A first real test may show that something is missing.
