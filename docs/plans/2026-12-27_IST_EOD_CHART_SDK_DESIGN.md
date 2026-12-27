# EOD Chart SDK · design · 27 December 2026 IST

**Status:** **accepted by the owner on 27 December 2026,** with the recommendations of section 13. This is the plan, not yet a yes for building: each phase of section 10 needs its own. Open is only the licence of the SDK (question 9).
**Changed on 27 December 2026, on the owner's word:** Pine Script of TradingView is run directly (section 6). Before, it was only to be translated.
**Corrected on 27 December 2026, on the owner's word, after the acceptance:** EOD Chart is standalone, and each broker is connected directly. DhamTaHub-X is a separate application. The accepted text had it as the first real source of prices. Now a plugin for its API is an optional extra (sections 1, 2, 5, 10, 11 and 13).
**Baseline:** the code was read at `main @ 520e7525`, together with the broker guide and starter kit of [PR #419](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/419). DhamTaHub-X was read and not changed.
**Project path:** `E:\TA Projects\EOD Charting Platform`.
**Belongs to:** the [Broker design](2026-12-25_IST_BROKER_SECTION_DESIGN.md), which stays in force for brokers.

**Goal.** One SDK, as AmiBroker has its ADK. With it, any developer or AI agent can make an add-on for EOD Chart without the source code of the app, and another program on the same PC can work together with the app.

## 1. Short answer

- **One SDK with three ways to connect.** One way alone cannot do everything safely.
- **Way A, a program beside the app:** brokers, the engine for Pine Script, fundamentals, sending alerts elsewhere. The part for broker prices is built.
- **Way B, an add-on inside the app:** indicators, scanners, strategies, drawing tools and widgets. First as formulas in a text file, which need no sandbox. Then as scripts in a sandbox.
- **Pine Script of TradingView is run directly,** by an engine in a program of its own beside the app. A trial comes first.
- **Way C, a bridge into the app:** the owner's own backtester, and a trading terminal outside. Not built.
- **Brokers are connected directly,** each with a plugin of its own. A plugin for the API of DhamTaHub-X is an optional extra.
- **Orders come last,** with a design of their own.

## 2. What the owner wants

From the messages of 27 December 2026. The order of work that the owner agreed to: brokers; indicators and scanners; chart drawings and windows; data sources, alerts and strategies; trading.

| # | The owner's point | Here |
| --- | --- | --- |
| 1 | Brokers are added directly, for data and for trading. The API of DhamTaHub-X can be used as an optional extra | Way A, section 5 |
| 2 | Indicators from outside, like those of AmiBroker and TradingView | Way B, section 6 |
| 3 | The data source is part of the broker. Fundamentals can come from outside, later | Sections 5 and 8 |
| 4 | Alerts can go to a phone, another app or email | Section 8 |
| 5 | Strategies belong to indicators and scanners | Section 6 |
| 6 | A trading terminal in the app perhaps later. One outside must be able to connect | Ways A and C, sections 7 and 9 |
| 7 | The owner's own backtester works with the app | Way C, section 7 |
| 8 | Widgets can be imported | Way B, section 6 |
| 9 | Drawing tools can be imported | Way B, section 6 |

On point 3: live prices and history do belong to the broker. Official daily prices stay with Bhavcopy, as today.

## 3. What exists today

| Fact | Where |
| --- | --- |
| A broker is a program beside the app. It is installed, approved by its fingerprint, started and ended | [eod-broker-host](../../crates/eod-broker-host/src/lib.rs) |
| Guide, starter, shared kit and checking tool for brokers. They only work inside this repository | [Add a broker](../ADD_A_BROKER.md) |
| `eod-plugin-sdk` holds two different things: the broker messages, and the app's internal contract for Bhavcopy, Corporate Actions and the live feed. The second part is of no use outside | [broker.rs](../../crates/eod-plugin-sdk/src/broker.rs), [v1.rs](../../crates/eod-plugin-sdk/src/v1.rs) |
| Outside packages in JavaScript can be installed and are never run | [plugin_data.rs](../../src-tauri-shell/src/plugin_data.rs), [pluginLoader.ts](../../src/plugins/pluginLoader.ts) |
| A JavaScript SDK describes indicators, scanners, chart drawings and panels | [index.d.ts](../../packages/eod-plugin-sdk/index.d.ts) |
| Formulas are checked and calculated in Rust. The Scanner has a small set, the Backtester a larger one with ATR, MACD, Bollinger, ADX, Supertrend and Stochastic | [ast.rs](../../src-tauri-shell/src/native_scanner/ast.rs), [backtester_ext.rs](../../src-tauri-shell/src/native_scanner/ast/backtester_ext.rs) |
| Trades of the Backtester are shown as marks on a chart | [tradeMarks.ts](../../src/features/backtester/tradeMarks.ts) |
| Alerts are shown in the app, with a sound. They are sent nowhere | [intradayAlertStore.ts](../../src/features/alerts/intradayAlertStore.ts) |
| Other programs cannot ask the app for anything | no code found |

### The JavaScript SDK cannot be used as it is

Its shape was made before there was a plan to run outside code safely. Found by reading the code:

- **An indicator of a plugin cannot be chosen by the user.** The chart would calculate one, but no list offers it. Only lines are drawn; a histogram is left out.
- **A chart drawing gets the app's own canvas.** That cannot be handed into a sandbox. An add-on has to say *what* to draw, and the app draws it.
- **A scanner is called directly, symbol by symbol, in the window.** A sandbox answers later, not at once.
- **New bars are never announced to a plugin.** The function exists and nothing calls it.
- **There is no kind for** a strategy, a drawing tool or an alert sender.

No outside add-on has ever run, so these shapes can still be changed without breaking anyone's work.

## 4. The three ways

```text
            A  programs beside the app          B  add-ons inside the app
            brokers,                            formulas, scripts in a sandbox,
            Pine engine, fundamentals,          widgets
            alert senders
                       │                                   │
                       ▼                                   ▼
                 ┌───────────────────────  EOD Chart  ───────────────────────┐
                 │   prices · charts · scanner · alerts · approvals · keys   │
                 └────────────────────────────▲──────────────────────────────┘
                                              │
                          C  bridge, only on this PC, one key for each program
                          own backtester, trading terminal, scripts, Excel
```

| | A. Program beside | B. Inside, in a sandbox | C. Bridge |
| --- | --- | --- | --- |
| Who starts it | The app | The app | The user, by themselves |
| Language | Any that gives a program | Our formulas, or JavaScript | Any |
| Can reach the internet and files | Yes, with the user's rights | No, unless a permission says so | It is a program of the user's own |
| If it breaks | The app goes on | The add-on is switched off, the app goes on | The app goes on |
| Windows and Mac | One program for each | The same file for both | The same messages for both |

**Why not one way for all?** A broker needs the internet and must keep running, so it cannot be in a sandbox. An indicator comes from many people and has no need of the internet, so it should not get the user's rights. The Pine engine is the one exception in way A: a program beside the app that is built without these rights. An own backtester is started by the user, not by the app.

### How others do it

| Program | What it shows |
| --- | --- |
| AmiBroker | Its ADK is for plugins in the form of Windows files (DLL): formula functions, data and optimizers. The connection to a broker is a [program of its own](https://www.amibroker.com/at/), and other programs control it [from outside](https://www.amibroker.com/guide/objects.html). So AmiBroker has all three ways as well |
| NinjaTrader | Add-ons run directly on the computer. Its help says to install only those from a [source you trust](https://ninjatrader.com/support/helpGuides/nt8/using_3rd_party_add-ons.htm) |
| Figma | Plugins run in a [closed JavaScript engine](https://www.figma.com/blog/how-we-built-the-figma-plugin-system/), and their windows in a closed frame |
| Zed | Extensions are [WebAssembly](https://zed.dev/blog/zed-decoded-extensions) and are run apart from the editor |

## 5. Way A: programs beside the app

### Brokers

As built and described in the [Broker design](2026-12-25_IST_BROKER_SECTION_DESIGN.md#10-the-plugins-one-for-each-broker). Each broker has a plugin of its own that talks to it directly, and anyone can add one later. No other application is needed for that.

**Optional: the API of DhamTaHub-X.** It gives the data of one login to several applications on the same PC. Its plugin is written in [PR #422](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/422) and not tested with the real DhamTaHub-X yet. It is useful when AmiBroker and this app shall both be live with one login, because Definedge allows [one live connection for each user](https://www.definedgesecurities.com/api-docs/docs/websocket). Data only.

### Data and trading are two permissions

A broker that may give prices may not send orders. Each is switched on by itself, as the Broker design says. Orders need version 2 of the messages (section 9).

## 6. Way B: add-ons inside the app

### Two forms

| | Formula | Script |
| --- | --- | --- |
| What it is | A text file with our own formulas | JavaScript in a sandbox |
| Good for | Most indicators, scanners and strategies | What a formula cannot say, drawing tools, widgets |
| Speed | High: it is calculated in Rust | Lower. Has to be measured |
| Danger | None: it contains no program code | Small: the sandbox gives it nothing by itself |
| Needs | More functions, and lines as a result instead of yes or no | The sandbox |

**Formulas come first.** They need no sandbox, work the same on Windows and Mac, and are easy for an AI agent to write.

### One file for an indicator, a scanner and a strategy

They are the same thing with more or less in it, as the owner said:

```text
name:    "My trend"
inputs:  length = 20 (2 to 200)

fast   = ema(close, length)
slow   = ema(close, length * 3)

plot   fast  on price
plot   slow  on price

signal long when crossover(fast, slow)       ← the Scanner can use this
exit   long when crossunder(fast, slow)      ← the Backtester can use this
```

- With `plot` it is an indicator. With `signal` it is a scanner too. With `exit` it is a strategy too.
- **This writing is an example, not decided.** It is settled in phase 3, together with the formulas of the Scanner and the Backtester, so that there is one language and not three.
- **A strategy never sends an order.** It gives signals. What happens with them is decided elsewhere (section 9).
- The calculation of the Backtester stays in Rust.

### Indicators of AmiBroker and TradingView

| From | Possible? |
| --- | --- |
| AmiBroker plugin (DLL) | **No.** It is a Windows file made for AmiBroker's own inner parts, and could never run on a Mac |
| AmiBroker formula (AFL) | **In part, translated.** It is text. The common functions can be translated into our form by an AI agent, not the whole language |
| TradingView (Pine Script) | **Yes, run directly.** See below. Translating into our form stays possible, for scripts that have to be fast in the Scanner |

A translated indicator is compared with values that the user takes from the other program. The SDK gets instructions for both.

### Pine Script, run directly

**What the user does**

1. In the list of indicators, choose **Import Pine Script…** and paste the text, or pick a `.pine` file.
2. The app reads it and shows its name, its kind (indicator, strategy or library) and its settings. If something in it is not possible, the app says what and in which line, and does not add it.
3. Add it to a chart like any other indicator. Its `input` lines become the settings window.

The app does not fetch scripts from TradingView. Scripts whose source TradingView does not show cannot be imported.

**How it works**

```text
EOD Chart  ── script, settings, bars ──►  Pine engine (a program of its own)
           ◄── numbers, things to draw ──  no internet, no files
```

The engine is [PineTS](https://github.com/LuxAlgo/PineTS), version 0.13.2 of December 2026 when this was read. It takes the bars from the app, so it needs no internet. The app draws what comes back.

**Why beside the app and not in it**

- PineTS turns a script into JavaScript and runs that text as code. The security rules of the app's window forbid exactly this, and they should stay as they are.
- A script that hangs is ended with its program. The app goes on.
- The licence of the engine then belongs to a program of its own (see "Licence of the engine").
- Built with [Deno](https://docs.deno.com/runtime/reference/cli/compile/), it is one file for each system, Windows and Mac. Deno gives a program [no internet and no files](https://docs.deno.com/runtime/fundamentals/security/) unless that is allowed when it is built. Here nothing is allowed. So it has *less* than the user's rights, unlike a broker plugin.

**What will work**

Read in the project's [own lists](https://github.com/LuxAlgo/PineTS/tree/main/docs/api-coverage), not tried.

| In the script | Here |
| --- | --- |
| Version 5 and 6 | Yes. The project calls version 6 "experimental". Older versions: no |
| Calculations (`ta`, `math`, arrays, maps, matrices) | Yes, nearly all |
| `plot`, shapes, lines, labels, boxes, tables, fills | PineTS gives them. The app has to learn to draw some of them |
| `input` | Yes, as the settings window |
| Alerts | Later, with phase 6 |
| `request.security` (another symbol or time frame) | Not in the first version. Later only for symbols and time frames in the user's own database |
| Libraries (`import`) | When the user imports the text of the library as well |
| `strategy` | Second step: its trades are shown on the chart. PineTS names [some differences](https://github.com/LuxAlgo/PineTS/blob/main/docs/strategy.md) from TradingView |
| `while` and `for … in` | No: missing in PineTS |
| Data that the app does not have, such as company figures | No |

**One rule: a script is shown whole or not at all.** What the engine cannot do is refused with the reason. Nothing is left out in silence.

**Will the values be the same as on TradingView?** Not always, also when everything is right:

- The prices can differ: ours are from the exchange's Bhavcopy, with our own adjustments.
- Averages such as EMA depend on where the history begins.
- The engine can have faults. Its documents compare it with TradingView only in part.

**Other engines**

| Engine | Why not first |
| --- | --- |
| PineTS inside the app | Forbidden by the security rules of the window. The app and the engine would be one work, so the AGPL would count for the whole app when it is passed on |
| [Pinecone](https://github.com/ferranbt/pinecone), in Rust | Milder licence (MPL-2.0) and the language of our core, so it could be fast enough for the Scanner. Small, and what it can do was not checked. **Second choice in the trial** |
| A reader of our own that turns Pine into our formulas | No foreign licence, and fast. Only for simple scripts, and never finished, because Pine goes on changing |
| [PyneCore](https://github.com/PyneSys/pynecore) | Needs Python, and an online service to translate Pine |
| [pine-transpiler](https://github.com/Opus-Aether-AI/pine-transpiler) | Its result is made for TradingView's own chart library |

**The trial comes first.** It is small, and is thrown away if it fails. The owner decides with its numbers:

1. Five known indicators with the same bars, compared with the values on TradingView.
2. The time for one indicator with 5,000 bars, and for ten charts at once.
3. The size of the program, its memory, and the time of its first start.
4. Scripts that try to reach a file, the internet or to run for ever. Each has to fail.

If it fails, translating stays as the way.

**Only on charts at first.** Whether Pine is fast enough to scan thousands of symbols is measured, not assumed. The built-in Backtester stays the one whose results count.

**Licence of the engine**

- PineTS has the licence AGPL-3.0. **For the owner's own use it asks for nothing.** The project says so, and so does the [licence](https://www.gnu.org/licenses/agpl-3.0.html).
- **If the app is passed on:** the engine goes with its own source code, under the AGPL. Two programs that only exchange messages are [normally separate](https://www.gnu.org/licenses/gpl-faq.html#MereAggregation), so the app would keep a licence of its own. The same page says that very close exchange can change this, and that courts decide in the end. So the messages stay simple, and the engine is a download of its own, not a part of the app's package.
- The other way is a commercial licence. LuxAlgo asks [1,199 dollars a year for each developer](https://vela.dev/pricing/), below a revenue of 500,000 dollars, and sells it only together with its chart library.
- **Before the app is given away or sold with this engine, a lawyer should look at it.**

**Licences of the scripts**

- The user's own scripts: no question.
- Scripts of others: open scripts on TradingView have the Mozilla licence 2.0 unless they say otherwise. [TradingView's terms](https://www.tradingview.com/policies/) also limit how its content may be used. Whether they allow running a published script in another program is not settled here. Ask the author when in doubt.
- **The app and the SDK contain no script of anyone else.** For AFL and for translations the same rules count.
- "Pine Script" and "TradingView" are trademarks of TradingView. The app says that it is not connected with TradingView.

### The sandbox for scripts

**Recommendation:** QuickJS, a small JavaScript engine, compiled to WebAssembly and run in a worker of its own. It is the way of Figma.

- The app's present security rules already allow WebAssembly and workers, so they need not become weaker.
- The same file works on Windows, Mac and Linux.
- A script has nothing at first: no internet, no files, no window, no other add-on. It gets bars and settings, and gives numbers or things to draw.
- A script that takes too long or too much memory is stopped and switched off, with the reason.
- **It needs a new library.** The owner is asked before it is added.
- **To be measured before anything is built on it:** one indicator with 5,000 bars, and one scanner over all NSE shares. If a scan is too slow, scanners stay with formulas.

Also looked at: WebAssembly in Rust (Wasmtime) is faster, but each developer would have to compile, and the app grows. A plain worker without an own engine is no safe border.

### What a script may give back

| Kind | It gives |
| --- | --- |
| Indicator | Named rows of numbers. The app draws them as lines, histograms, bands or points |
| Scanner | Match or not, direction, score and reasons |
| Chart drawing | A list of things to draw: line, box, text, marker, filled area, each with time and price. **The app draws them** |
| Drawing tool | Its points, and what to draw from them. The app does the moving, snapping, saving, undo and zoom |
| Widget | A window of its own in a closed frame. It asks the app for data by messages |

**Drawing tools come late.** They touch saving, undo and the zoom of the chart, where the Fibonacci tools needed long work until they were right.

## 7. Way C: the bridge

Another program on this PC connects to EOD Chart. The model is DhamTaHub-X's connection for other apps, which the owner knows already.

**What the user does:** in **Settings**, switch on **Let other apps connect**, add a program by name, choose what it may do, and copy its key.

### Rules

- **Off at first.** With the switch off, nothing listens.
- **Only this PC** (`127.0.0.1`), never the network. A page in a browser is refused.
- **One key for each program,** shown once. Removing the program ends its access at once.
- **Ordinary web requests with JSON answers,** so any language can use it.
- **Reading never holds up the app.** Long answers come in parts.
- It never gives a login of a broker, and never writes a price into the database.

### What a program can do

| Permission | What it gives | Phase |
| --- | --- | --- |
| Read | Symbols, watchlists, daily bars (raw or adjusted, always named), intraday bars, the symbol of the open chart | 5 |
| Live | Prices of the broker that is connected here | 5 |
| Show | Marks, lines and results of the program on a chart, and a report window. They are kept apart from the user's own drawings | 5 |
| Signals | A signal that becomes an alert | 6 |
| Paper orders | Trades with play money | 8 |
| Real orders | Only with the design of section 9 | 8 |

### The owner's own backtester

1. It reads bars over the bridge, with the kind of price named (raw or adjusted for splits, bonuses and dividends).
2. It calculates by itself.
3. It sends its trades back. The app shows them on the chart, with the marks that the built-in Backtester uses.

**Also useful, and possible before the bridge:** a file with trades (CSV) that the app reads and shows. Then a backtester of any kind works with the app without a connection.

The built-in Backtester stays as it is.

## 8. Alerts and fundamentals

### Alerts to a phone, another app or email

| Way | How | Needs |
| --- | --- | --- |
| Any app or service | A message to an address that the user enters (webhook), as [TradingView does](https://www.tradingview.com/support/solutions/43000529348-about-webhooks) | Nothing new |
| Phone, with ntfy | The same, in the form of [ntfy](https://docs.ntfy.sh/publish) | The ntfy app on the phone. The name of the topic is like a password |
| Phone, with Telegram | A bot of the user's own | Its key, kept encrypted as a broker login is |
| Email | Through the user's mail provider | Probably a new library, so it comes last |

- The first three can be built into the app, because it can already send web requests. They need no add-on.
- For everything else, a program beside the app can take alerts (way A).
- **The PC has to be on and EOD Chart open.** There is no server of our own.
- Many alerts at once are put together into one message, because such services [limit how much is sent](https://core.telegram.org/bots/faq).
- An alert goes out only to places that the user entered and switched on.

### Fundamentals

A program beside the app gives results, ratios or shareholding for a symbol, with the date and the source of each number. They are kept apart from prices. Not planned further here. Whether a source allows this use has to be read first.

## 9. Trading

**Not part of this design.** It needs one of its own, and the points of section 9 of the Broker design stay as they are: paper first, a confirmation for each order, limits, a kill switch, and never sending an order again by itself.

What this design has to leave room for:

- **Two directions.** The app sends orders to a broker (way A). A terminal outside gives orders to the app (way C), or gets signals from it.
- **One place where orders go through.** Limits, confirmation and the kill switch are there, whoever asked.
- **An add-on inside the app can never send an order.**

### Rules in India

Read on 27 December 2026. **To be checked with the broker before any work on orders.** NSE's own circular could not be opened.

| Rule | Source |
| --- | --- |
| A fixed internet address (static IP) that the broker knows, a login with two steps, and a key for each user are needed for algo trading over a broker's API | [SEBI, 4 February 2025](https://www.sebi.gov.in/sebi_data/attachdocs/feb-2025/1738665456458.pdf) |
| Market data does not need the fixed address, orders do | [Definedge](https://www.definedgesecurities.com/api-docs/docs/), [Zerodha](https://support.zerodha.com/category/trading-and-markets/general-kite/kite-api/articles/static-ip) |
| A self-made algo needs no registration up to 10 orders a second | [Zerodha's summary](https://zerodha.com/z-connect/general/a-comprehensive-overview-of-nses-circular-on-the-new-retail-algo-trading-framework) |
| Someone who gives **others** the means to place algo orders over a broker's API can be an "algo provider" and needs the approval of the exchange. If the logic is hidden, also a registration as Research Analyst | SEBI, as above |

The last rule matters if the app or a strategy is ever passed on. For the owner's own use it probably does not.

## 10. Phases

Each phase is work of its own, with its own yes, backup, change record and pull request.

| Phase | What | New library |
| --- | --- | --- |
| **1. First real prices** | The plugin for a first real broker, then one trading day of tests. Proposed: Definedge. The optional plugin for DhamTaHub-X is written and gets its own live test | Probably one, in the broker's plugin |
| **2. The SDK as a package** | The broker part of the SDK in a crate of its own. A ZIP with guide, instructions for AI agents, starter, sample and checking tool, that works without this repository | None |
| **3. Formulas** | One formula language. Indicators, scanners and strategies as text files that can be imported | None |
| **4. Pine Script** | The trial. If it is good: the engine beside the app, import, indicators on charts. Then strategies and `request.security` | PineTS and Deno, both only in the engine's own program |
| **5. Bridge, reading and showing** | Way C for the owner's own backtester. The file with trades can come first | One for the small web server, or none if it is written by hand |
| **6. Alerts and scripts** | Alerts to webhook, ntfy and Telegram. The sandbox, first as a measurement. Then script indicators | One for the sandbox |
| **7. Widgets, chart drawings, drawing tools** | In this order | None expected |
| **8. Trading** | A design of its own first. Paper, then real orders | Not known |

History for gaps and charts that move with each price are steps 6 and 7 of the Broker design. They fit after phase 1.

**Pine Script** needs phase 3, because the app learns there to show indicators from outside. Its trial can be made at any time before.

**Different from the owner's order:** the bridge comes earlier, because the own backtester needs it. Drawing tools come later, because they are the hardest. Alerts can be taken earlier at any time; they depend on nothing else.

**Why a real broker first:** it is the first real test of the whole broker system, and the messages are proven before the SDK is given to anyone. Definedge is proposed because the owner has a login there.

## 11. The package

```text
EOD-Chart-SDK/
  README.md               what it is, where to begin
  AI_INSTRUCTIONS.md      rules and steps for any AI agent
  brokers/                guide, messages with examples, starter, sample    phase 2
  formulas/               language, examples, how to translate              phase 3
  pine/                   what works, how to compare the values             phase 4
  bridge/                 requests, examples in Python and C#               phase 5
  scripts/                types, examples                                   phase 6
  tools/windows/          check_broker.exe
  tools/macos/            check_broker
```

- **It contains no source code of the app,** no database, no login and no project notes.
- **One source.** The package is put together by a script from this repository. Nothing in it is written twice.
- **In the code:** `broker.rs` and `eod-broker-kit` go into a crate for the outside. `eod-plugin-sdk` stays the app's inner contract and refers to it, so the app does not change.
- **A login is never given to the developer or the AI agent.** The user does the login test, with the checking tool.

### Versions

- `0.x` is a preview. It may still change.
- **`1.0` for brokers comes after two real brokers work with it.** From then on, newer versions of the app go on accepting plugins of version 1.
- Each part of the SDK has its own version, so a change of the scripts does not touch brokers.

### Windows and Mac

- Windows first. The owner has no Mac at the moment, so everything for it is marked "not tested on a Mac" until there is one.
- Formulas, scripts and the bridge are the same on both. Programs (way A and the checking tool) are built once for each system. GitHub can build them, so nobody needs both computers.
- For a Mac there is one program for Intel and Apple Silicon together, because `broker.json` names only one.
- macOS blocks downloaded programs that Apple has not checked, until the user allows them by hand. To avoid that, a paid Apple developer account is needed.
- A broker login is kept only until the app closes there. Keeping it safely needs the Mac's Keychain, which is work of its own.

### Two things outside the code

- **The repository is public.** Everyone can read the source of the app there today, with or without the SDK.
- **It has no licence.** Before the SDK is given to others, the owner decides what they may do with it.

## 12. Safety

### Permissions

The user sees them before an add-on is approved, and can take them away.

| Permission | Who can have it |
| --- | --- |
| Read the bars it is asked to calculate | Every add-on |
| Read other symbols and watchlists | Scripts, widgets, bridge |
| Reach named internet addresses | Widgets. Never a formula, an indicator or a scanner |
| Show something on a chart | Scripts, bridge |
| Take alerts | Programs beside the app |
| Paper orders, real orders | Only as in section 9 |

### What no add-on can do

1. Change official daily prices, raw `.eod` files or the adjusted store.
2. Approve a Corporate Action.
3. Read a login, or the data of another add-on.
4. Send an order by itself.
5. Start by itself after it was installed or changed. A changed file needs a new approval.

### What this does not protect from

- **A program beside the app has the user's own rights,** but for the Pine engine, which is built without them. The approval shows which files run, not that they are safe.
- An add-on can be wrong without being bad. A strategy that looks good can still lose money.
- The checking tool finds broken rules, not bad intentions and not wrong prices.

## 13. What the owner decided

The owner accepted the design on 27 December 2026, and with it these recommendations. Question 9 stays open.

| # | Question | Accepted |
| --- | --- | --- |
| 1 | One SDK with three ways? | Yes |
| 2 | Which real broker first? | Corrected after the acceptance: DhamTaHub-X is no broker, and its plugin is an optional extra. Proposed: Definedge, directly. It needs the owner's yes |
| 3 | Formulas as text files before scripts? | Yes. They are safe and fast, and need no sandbox |
| 4 | One formula language for indicators, Scanner and Backtester? | Yes. Existing scans and saved strategies must give the same results as before |
| 5 | How do scripts run? | In a QuickJS sandbox, if the measurement is good enough |
| 6 | Pine Script directly? | **Wanted by the owner.** With PineTS in a program of its own beside the app, after a trial with good numbers |
| 7 | The bridge: first only reading and showing? | Yes. Orders only with the trading design |
| 8 | Alerts to a phone: which first? | Webhook and ntfy, then Telegram, then email |
| 9 | Which licence does the SDK get? | Open. It is needed before anyone else gets it |

## 14. Risks

| Risk | Answer |
| --- | --- |
| The SDK is fixed too early and has to change | It stays a preview until two real brokers work |
| Too much at once | Eight phases, each useful alone. The owner can stop after any of them |
| A Pine script gives other values than TradingView | Compared in the trial. The app says that small differences are possible, and why |
| PineTS ends, changes its licence or cannot follow a new version of Pine | It is a program of its own that can be exchanged. The app only knows the messages |
| A script breaks out of the engine | The engine checks the script itself, and its program has no internet and no files |
| Translated indicators give other values | A comparison with the values of the other program is part of the translation |
| Scripts are too slow for a scan | Measured first. Scans stay with formulas then |
| Another program on the PC misuses the bridge | Off at first, a key for each program, reading only at first |
| Phase 3 meets other work on the Backtester. On 27 December 2026 the main folder has a draft plan "Backtester V2" that is not on GitHub yet | Settle first which of the two changes the formulas |
| Changing the formulas breaks saved scans | The present tests stay unchanged and have to pass |
| Definedge changes its limits | The plugin tells the app its limits. The app has none written in |

## 15. What does not change

- Bhavcopy, Corporate Actions with their three steps, raw `.eod` files and the adjusted store.
- The present Scanner rules, own signal rules, saved strategies and the Backtester.
- The Broker design.
- DhamTaHub-X. It is a separate application. If the optional plugin needs something there, that is separate work with its own yes.
- With no add-on and the bridge switched off, the app works as it does today.

## 16. What was not checked

- NSE's circular on algo trading, and the limits of Dhan, Upstox and Zerodha at the source.
- AmiBroker's own documents of the ADK. What is said here about its kinds of plugins is from AmiBroker's release notes.
- The speed of any sandbox.
- **PineTS was read about and not run.** Not known: whether it gives right values, how fast it is, how large its program gets, and whether it runs well when built with Deno.
- What the terms of TradingView and the AGPL mean for this app in law. This is no legal advice.
- The present protection of Zed and Figma. What is said here is from their own articles.
- Anything on a Mac.

**Next step:** phase 1, the plugin for the first real broker, on the owner's word. Proposed: Definedge.
