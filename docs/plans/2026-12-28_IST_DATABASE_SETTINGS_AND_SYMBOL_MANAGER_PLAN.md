# Database Settings and Symbol Manager · plan · 28 December 2026 IST

**Status: approved by the owner on 28 December 2026. Built are step 2, Database Settings** ([change record](../changes/2026-12-28_IST_DATABASE_SETTINGS.md)), **step 3, the symbol list** ([change record](../changes/2026-12-28_IST_BROKER_SYMBOL_LIST.md)), **and step 4, the Symbol Manager for shares and indices** ([change record](../changes/2026-12-28_IST_SYMBOL_MANAGER.md)). Step 5, futures, options and MCX, came with [PR #435](https://github.com/dhamnaik-lab/TickAnvil/pull/435) on 29 December; step 6 is not built. **Steps 2 to 4 are merged since 28 December 2026** ([PR #430](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/430)). Step 1 was done in the application instead of the checking tool: see the [live test](../changes/2026-12-28_IST_DEFINEDGE_LIVE_TEST.md). Each step of section 7 needs its own yes.
**Project path:** `E:\TA Projects\EOD Charting Platform`. **Baseline:** `main @ 869ec85d` with [PR #426](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/426).
**Belongs to:** the [Broker design](2026-12-25_IST_BROKER_SECTION_DESIGN.md). Where the two differ about switches and the watchlist, this plan is the newer one.

**Goal.** As in AmiBroker, a database has one data source: local, or a broker. And a new symbol gets into a database by a search in the broker's own list, not only from Bhavcopy.

## 1. What is wrong today

| Today | Why it is a problem |
| --- | --- |
| Live prices go into the database that is open when the user presses Connect. No page names it | A wrong database can be filled without a warning |
| The watchlist is remembered by its number and name | A copy of a database has the same ones, so this check does not notice a copy |
| Three switches, the login, the watchlist and Connect are on **Settings > Brokers**, the intraday options in **File > Intraday Settings**, the status in **Chart > Live Feed and Replay** | Nobody finds the way through |
| "Add symbol" of a watchlist searches only what the database already has | Only a symbol that was imported before can be added. In a new database that is none |
| The app can only ask a plugin "do you have this very symbol?" | It cannot show what the broker has |
| The Definedge plugin reads shares and indices only | No futures, options or MCX |

## 2. Database Settings

One window, **Database > Database Settings**, beside "Open Database". (The first sketch said File. The app has a Database menu, so it belongs there.)

```text
 Database Settings
 ------------------------------------------------
 Database:      Intraday Database Test
 Data source:   [ Definedge            v ]   Local (no live prices), or an added broker
 Live symbols:  [ My watchlist         v ]   45 of 500   [ Symbol Manager... ]
 Login:         Logged in until 5:30         [ Log in... ]

 [ Intraday Settings... ]          [ Connect ]  [ Close ]
```

1. **The choice belongs to the database** and is kept in it: the data source and the watchlist. A new database, and every database of today, begins with **Local**.
2. **Local** means: no Connect, no broker, nothing changes for an end-of-day database.
3. **Connect** uses the open database and what it says. Nothing connects by itself, as today.
4. **A copied or moved database asks once.** The folder is remembered with the choice. If it is another one, the window says "This database was copied or moved" and wants the data source confirmed before Connect.
5. **While a feed runs, it stays with its database,** also when another one is opened, as today. In the other database, Connect says which one is connected and offers to disconnect it. Only one feed runs at a time.
6. **After Database > New Database, this window opens,** so that a new live database is ready in one go: data source, login, symbols, Connect. Closing it leaves the database on Local.
7. **The status bar always names the database of the feed:** `Definedge: connected > Intraday Database Test`. A click offers Connect or Disconnect, and Database Settings. With **Local** and no feed, nothing is shown there. The label for the open chart (live, delayed, stored) stays.

**Settings > Brokers** then has only: add, log in, forget the login, remove. The switches "Brokers", "Enabled" and "Use for live prices" go away, with the watchlist and Connect.

- Approving a plugin is what allows it, and choosing it as a data source is what uses it. A program still runs only during a login and while it is connected.
- This replaces rules 1 to 3 and 5 of section 5 of the Broker design.
- A broker that is switched off today stays unused until a database chooses it.

**Chart > Live Feed and Replay** stays for the replay, the waiting ticks and the live scan.

## 3. Symbol Manager

**Database > Symbol Manager**, also from Database Settings and from "Add symbol" of a watchlist when nothing was found.

```text
 Symbol Manager            Source: Definedge, list of 28 December
 ---------------------------------------------------------------
 Search: [ nifty     ]  Type: [ Futures v ]  Exchange: [ NFO v ]

 [x] NIFTY-29DEC2026-FUT     lot 65    linked
 [ ] NIFTY-25JAN2027-FUT     lot 65    linked

 [ ] Use the broker's own names
 Add to: [ My watchlist v ]                     [ Add selected ]
```

- It also shows the symbols that need attention: not found at this broker, renamed, or expired.
- Paste a list, or import a text file. The window shows first what was found and what not, and adds nothing before the user agrees.
- With **Local** as the data source it says that a broker is needed for a search. Import Data works as today.

### Built into the app, or a plugin?

**Built in,** as the owner suggested on 28 December 2026, and plugins work with it:

- **The Symbol Manager is a part of the app.** It writes into the user's database and decides under which name prices are stored. That needs one set of rules, not one for each plugin.
- **A broker plugin gives its list and its codes.** It never writes into the database and never decides a name.
- **Add-ons** (indicators, scanners, a bridge to another program) may read symbols and watchlists later, with the user's permission, as the [design of the SDK](2026-12-27_IST_EOD_CHART_SDK_DESIGN.md) says. Adding symbols from outside is not planned here.

### Taken from DhamTaHub-X

Its program was read and not changed. It does it the same way: the lists come from the brokers, and the names and the matching are in the program.

| There | Here |
| --- | --- |
| **AmiBroker Import, Custom Catalog Search:** search, exchange, category, the list on the left and the selection on the right | The search of the Symbol Manager |
| **AmiBroker Import, Watchlist Import:** official lists such as Nifty 50 | Exists here already in **Watchlist**. Its symbols get their links in step 4 |
| **Symbols:** each live symbol with price, ticks per second and status | A "Live" view with symbol, last price, time and status, in step 4 |
| One name for each symbol, the same at every broker, and the broker's own code beside it | The links of section 5 |
| An index comes before a share, NSE before BSE, because a name has no exchange there | **Not taken over.** Here every symbol has its exchange, and a question is asked instead |

## 4. The two kinds of names

**The kind belongs to each symbol, not to the app.** Prices are stored under a name, so an app-wide switch would store the same share twice.

| | Exchange name (standard) | The broker's own name |
| --- | --- | --- |
| Shares, indices | As in the database today: `NSE` `RELIANCE`, `NSE_INDEX` `NIFTY` | |
| Futures | `NFO` `NIFTY-29DEC2026-FUT` | Exchange `DEFINEDGE-NFO`, symbol `NIFTY29DEC26F` |
| Options | `NFO` `NIFTY-29DEC2026-25000-CE` | Exchange `DEFINEDGE-NFO`, the broker's ticker |
| Joined to the daily chart | Yes, for shares and indices | No |
| Another broker later | The same symbol goes on | Belongs to this broker only |

- The names of contracts are those that DhamTaHub-X and the owner's AmiBroker use. A name may have 32 bytes and an exchange 16 in the files of today, so the longest names are checked before they are offered.
- `DEFINEDGE-` keeps the names of two brokers apart. A long broker ID needs a short form, to be decided in step 6.

## 5. How it works inside

```text
 plugin --(its whole list, once a day)--> broker list, outside the database
                                              |  search
 Symbol Manager --(Add)--> the symbol, in the database --> watchlist
                                              |
                            link: this symbol = this code at this broker
                                              |
                        Connect and history ask the plugin with the link
```

| Part | What it does | Where |
| --- | --- | --- |
| **Broker list** | A cache for each broker, loaded at most once a day when the user searches or connects. Can be deleted at any time | The app's own broker folder, a small SQLite file |
| **Symbols** | New table `market_symbols`: exchange, symbol, kind, name, underlying, expiry, strike, lot size, price step, ISIN, and which kind of name | In the database |
| **Links** | New table `broker_links`: broker, exchange, symbol, the broker's code and name, how it was matched, when it was last checked | In the database |
| **Matcher** | Turns a line of the broker's list into the app's name, and compares it with what is there | Rust, without a window or a network, so it is tested by itself |
| **Data source** | Broker, watchlist and folder, as one entry of the existing `settings` table | In the database |

**`market_symbols` is apart from `instruments`.** Bhavcopy, Corporate Actions and the daily scanner work with `instruments`, and must not meet an option there. A share that `instruments` has gets only a link. The symbol search shows both, as it does today for symbols that have only intraday prices.

**Matching, in this order:**

1. The same exchange and name. For a contract: the same underlying, expiry, strike and side.
2. For a share, the ISINs are compared. If both have one and they differ, the user is told and asked. `NSE:MITTAL` is such a case today.
3. Another name with the same ISIN, such as `TAJGVK` and `KRISHNAGVK`, is **shown as a question**, and linked only when the user agrees.
4. **Symbols that came from AmiBroker.** Its names have no exchange, so an index was imported under `NSE`. `Intraday Database Test` has `NSE:NIFTY` and `NSE:BANKNIFTY`, while Bhavcopy has `NSE_INDEX:NIFTY`. When the exchange has no share of that name but an index, the app asks: "`NSE:BANKNIFTY` is the index Nifty Bank at Definedge?" After a yes it is linked, and **the stored prices stay where they are, under their name.** `M-M` for `M&M` is asked in the same way.
5. Otherwise: not found. **Never a similar one.**

**A symbol without a link stays in the database** with all its prices and charts. `CRYPTO:BTCUSD` is an example: Definedge does not have it, so it gets no live prices, and nothing else changes.

**Later changes.** At each new list the links are checked. A code that now means something else is not used, and the user is told. An expired contract keeps its prices and is not asked for any more. When symbols are merged after a rename, their links go along.

## 6. The messages between app and plugin

A change of the messages, so it is named here for the owner's yes. The contract stays version 1, and plugins of today go on working.

1. `ready` can say `givesSymbolList: true`. A plugin that does not say it is asked for single symbols, as today.
2. New question `listSymbols` with the kinds that are wanted, and the answer `symbolList` in parts, because one line may have 1 MB. Each entry has the broker's code and name, exchange, kind, underlying, expiry, strike, lot size, price step and ISIN.
3. `startPrices` and `history` can carry the broker's code (`code`) beside the symbol. Only a plugin that gives a list gets it, and checks that it is still in its list.

The kit, the starter, the sample broker, the checking tool and the guide get the same. Other plugin authors have none of this yet, so now is the cheapest time.

**Definedge plugin:** its list has about 151,000 lines: 90,994 NFO, 17,987 MCX, 13,145 BSE, 12,071 currencies, 10,243 NSE, 6,936 BFO. Shares, indices, NFO, BFO and MCX are given. Strikes need the rule of its documents, with decimals. Currencies and bonds are left out at first.

## 7. Steps

Each is a pull request of its own and needs its own yes. The owner rebuilds the app after steps 2, 4, 5 and 6.

| Step | What | The owner sees |
| --- | --- | --- |
| 1 | The owner's live test of Definedge **with the checking tool only**: point 1 of its [change record](../changes/2026-12-28_IST_DEFINEDGE_PLUGIN.md). It needs no database | Whether the login and real prices work at all |
| 2 | Database Settings, the status bar, the short Brokers page | One place for everything |
| 3 | The messages, the kit, the checking tool, and the list of the Definedge plugin (shares and indices) | Nothing yet |
| 4 | Symbol Manager for shares and indices, with links | Symbols can be added to an empty database. The rest of the live test is done now, in `Intraday Database Test` or a new database |
| 5 | Futures, options and MCX, with expiry. [Written](../changes/2026-12-28_IST_DEFINEDGE_FUTURES_OPTIONS_MCX.md) on 28 December, merged in PR #435 | `NIFTY-29DEC2026-FUT` live |
| 6 | The broker's own names, paste and import of a list | Everything of section 3 |

**No copy of `EOD DATABASE` is needed,** on the owner's word of 28 December 2026: a live database is one of its own. `Intraday Database Test` has six symbols from imports: `BAJAJ-AUTO`, `BANKNIFTY` and `NIFTY` of `NSE`, and `BTCUSD` of `CRYPTO`, `REPLAY` and `REPLAY2`. With the plugin of today, `NSE:BAJAJ-AUTO` can get live prices there. `NSE:NIFTY` and `NSE:BANKNIFTY` need the question of section 5, so they come with step 4.

Step 2 does not need the live test, but a fault found there is cheaper to repair before more is built on it. Filling missing bars, step 6 of the Broker design, comes after step 4: it needs the links.

## 8. What does not change

- Daily prices, Bhavcopy, Corporate Actions, and the raw and adjusted price files.
- Ticks and 1-minute bars: their files and their place.
- Nothing connects by itself, one feed at a time, no orders.
- Logins stay encrypted outside the database, also when a database is copied to someone.
- An end-of-day database without a data source gets no new table and no new entry.

## 9. Tests

- **Matcher:** every rule of section 5, with lines of the real list; two contracts that differ only in strike decimals; the longest names.
- **Database:** Local by default; a copied and a moved database; a database of today opened by the new app, and one with a data source opened by the app of today.
- **Feed:** another database opened while connected; the watchlist deleted; a changed code.
- **Bhavcopy, Corporate Actions and the daily scanner** give the same results with and without contracts in `market_symbols`.
- **In the application, on copies:** a checklist in each change record, for the owner.
- The tests of `src-tauri-shell` are too large for the memory of this PC. GitHub runs them.

## 10. Risks

| Risk | What is done |
| --- | --- |
| Prices under a wrong name | Only exact matches, the ISIN as a second check, a question instead of a guess |
| Futures: each month is a contract of its own, so a chart ends with it | Said in the window. One continuous chart is later work with a design of its own |
| More than 500 symbols at Definedge | The number is shown beside the watchlist. Connect does not start with too many, as today |
| MCX trades until late in the evening | The plugin names its hours, 09:00 to 23:55, and they can be changed in Database Settings |
| An index had volume in the import from AmiBroker, and Definedge sends none for an index | Shown as it comes. Volume rules do not work on the new bars of such an index |
| Open interest is not stored | Not part of this plan |
| A 151,000-line list makes the search slow | Searched in SQLite with an index, and measured before step 4 is called done |

## 11. What the owner decides

| # | Question | Recommended |
| --- | --- | --- |
| 1 | The data source belongs to the database, and the three switches go away? | Yes |
| 2 | Exchange names as the standard, and the broker's own names for single symbols only? | Yes |
| 3 | The contract names of DhamTaHub-X, such as `NIFTY-29DEC2026-25000-CE`? | Yes |
| 4 | The change of the messages in section 6? | Yes, before others write plugins |
| 5 | The Symbol Manager is built in, and plugins give their lists to it? | Yes, as the owner suggested |
| 6 | The order of section 7? | Yes: the live test first, then step 2 |
