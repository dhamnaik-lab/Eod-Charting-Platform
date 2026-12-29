# The broker plugin for Definedge · plan · 28 December 2026 IST

**Status: approved by the owner on 28 December 2026, with the recommendations of section 9, and built.** What is different from this plan is in the [change record](../changes/2026-12-28_IST_DEFINEDGE_PLUGIN.md). The first part of the [live test](../changes/2026-12-28_IST_DEFINEDGE_LIVE_TEST.md) passed the same day. Since plugin 0.5.0, daily bars are given too, and the app loads [past prices](../changes/2026-12-29_IST_BROKER_BACKFILL.md).
**Project path:** `E:\TA Projects\EOD Charting Platform`. **Baseline:** `main @ 869ec85d`, with the branch of [PR #422](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/422).
**Belongs to:** the [Broker design](2026-12-25_IST_BROKER_SECTION_DESIGN.md) and the guide [Add a broker](../ADD_A_BROKER.md).

**Goal.** EOD Chart gets symbols, live prices and 1-minute history straight from Definedge, with a plugin of its own: `broker-plugins/definedge`. The app, the kit and the messages are not changed. No order is possible: the contract has no message for one.

**Read for this plan, on 28 December 2026:** Definedge's [API documents](https://www.definedgesecurities.com/api-docs/) as one [text](https://www.definedgesecurities.com/api-docs/llms-full.txt), its own [Python library](https://github.com/Definedge-Securities/pyintegrate) (MIT), and, read only, the Definedge plugin and notes of DhamTaHub-X, which were used with the real login on 24 December. No login was made here and no price was asked for.

## 1. One login at a time: read this first

**A new API login ends the one before it.** Definedge allows one API session and one live connection for each user. That is stricter than the notes said until now, which named only the live connection.

- **Logging in here ends the login of DhamTaHub-X,** and then AmiBroker gets no prices from it. A login there ends the one here. The Definedge MCP for AI assistants uses the same session.
- The normal website and mobile app of Definedge have sessions of their own and go on.
- So with Definedge alone, a day belongs either to DhamTaHub-X with AmiBroker, or to this plugin.

| The owner wants | Way |
| --- | --- |
| EOD Chart live, DhamTaHub-X without Definedge | This plugin |
| AmiBroker and EOD Chart live with one Definedge login | The optional [DhamTaHub-X plugin](../changes/2026-12-27_IST_DHAMTAHUB_X_PLUGIN.md) |
| Both live, each on its own | A second broker for one of them, such as Dhan |

The login help of the plugin says this before the user logs in.

## 2. What Definedge offers

| Question | Answer | Sure? |
| --- | --- | --- |
| Cost | Free for customers with an active account | Documented |
| Login | API token, API secret and a one-time password (SMS and email, or an authenticator app) | Documented, and used by DhamTaHub-X |
| How long | Until 05:30 the next morning | Documented |
| Fixed internet address | Only for orders, so not needed | Documented |
| Live symbols | 500 on one connection | Documented |
| Volume | Of the day, in `v` | Documented as "Volume" only. To be compared |
| Time of a price | `ft`, "Feed time" | **Form not documented.** Other brokers with the same server make send seconds since 1970. DhamTaHub-X reads several forms, and its real test showed prices about 0.1 seconds after their time |
| 1-minute history | About 150 days, prices as traded | Documented |
| Daily history | Up to 20 years, **adjusted** for splits and bonuses | Documented |
| Limit of requests | Exists and is kept secret. "Too many" is answered with 429 | Documented |
| List of symbols | Public file, new by 07:50 each trading day, 1.7 MB | Documented, and read from the copy that DhamTaHub-X keeps |
| Terms | Personal use, no passing on of the data | Documented |

## 3. How the kit is filled

### `ready`

- Two secret fields, API token and API secret, and the help text with section 1 in short.
- 500 symbols, Indian time, whole seconds, volume of the day (`dayTotal`), and a sign of life at least every 15 seconds.

### `log_in`

1. The token and the secret go to Definedge, which sends the one-time password or asks for the code of the authenticator app.
2. The plugin asks the user for it with `login.ask`, and exchanges it for the day's keys. It also sends the checksum that Definedge's own library sends and its documents do not mention, as DhamTaHub-X does.
3. Kept for **Connect**, encrypted by the app: the two session keys, the user and account number, and the end at 05:30.
4. For Connect, nothing is asked at Definedge. After 05:30 the plugin says at once that the login has ended. If another program has ended it, Definedge refuses the price connection, and the plugin calls `login_ended`.
5. The list of symbols is loaded here, because there is time for it: 60 seconds in the login form. Connect has only 10 seconds.

**Token and secret: the owner decides** (section 9, question 2). Without them the owner copies both from MyAccount every morning. With them, both fields can stay empty and only the one-time password is typed. The login form can already do this. The guide says "keep a token, not a password", so this is an exception: whoever has both still needs the one-time password.

### `find`

- The list is kept in the plugin's own data folder and loaded once a day. When a new one cannot be loaded, the old one is used for up to 4 days, with a note. After that the plugin gives an error.
- Only the lines of NSE and BSE cash and indices are read. The answer is the exchange and Definedge's number, such as `NSE|2885`.

### `start_prices`

- One thread, one connection. It logs in there, asks for all symbols in groups of 100, and calls `connected`.
- Definedge sends only what has changed, so the plugin keeps the last price, volume and time of each symbol.
- **A price is handed over only when the price or the volume changed.** A change of only the bids says nothing new.
- **The first message of each symbol is only remembered.** It is the last known price and can be old: after the close, an index came with 19:43 as its time. Otherwise the app could build an old minute anew from this one price. The cost: a quiet symbol shows no live price until it moves, and the volume of its very first trade after Connect is not counted.
- **Time:** only `ft` in seconds since 1970 is read. Nothing is guessed. A price without it, or more than 2 minutes ahead of the PC, is left out, and the user is told once.
- Every 10 seconds the plugin sends a ping, as Definedge's own library does, and every 50 seconds the documented heartbeat. The answer to the ping is the sign of life (`alive`). After 30 seconds without anything, the plugin reports a break. It does not connect again by itself.
- Prices are taken as text, never through `f64`.

### `history`

- 1-minute bars, at most 60 days in one request and nothing older than 149 days. One request at a time, at least 0.35 seconds apart. After "too many" it waits 5, 10 and 20 seconds, and gives up with a clear text before the app's 60 seconds are over.
- **Daily bars are refused, with the reason.** They are adjusted and the app's own are not, and the contract has no field that says so. The app does not ask for them today: daily prices come from Bhavcopy. The checking tool will therefore show `FAIL` for the one line "daily history".

## 4. Names of symbols

Compared on 28 December 2026 with a script that follows these rules: Definedge's list of 27 December, and the symbols of the app's database. Both were only read.

| Exchange in the app | Rule | Known, of the active ones |
| --- | --- | --- |
| `NSE` | The same symbol, in the series `EQ`, `BE`, `BZ`, `SM`, `ST`, `SZ` | 3,311 of 5,478. In 3,310 the ISIN is the same too. The other one is `MITTAL`, whose ISIN is different in the two lists. Most that are not known are bonds and treasury bills |
| `BSE` | The same symbol, without the debt groups `F` and `G` | **5,170** of 22,836. The DhamTaHub-X plugin has 2,371. Where the app has a security code, all 4,781 agree |
| `NSE_INDEX` | The same letters and digits, and a written table | 48 of 178: 44 by their letters, and `NIFTY`, `BANKNIFTY`, `FINNIFTY`, `MIDCPNIFTY` from the table |
| `BSE_INDEX` | The same | 10 of 189: 9 by their letters, and `SENSEX50` from the table |

- **`BSE:RELIANCE` gets the prices of BSE,** because every request here names the exchange. Through DhamTaHub-X it is not known.
- **Never a similar name.** Definedge shortens many index names, such as `NIFTY SMLCAP 250`. Each further pair for the table is checked by hand first: its close of a day against the app's own daily price. That is later work, not part of the first version.
- **Renamed shares under their old name are not known,** such as `NSE:TAJGVK`, now `KRISHNAGVK`. The new name is.
- `INDIAVIX` came without a time after the close, in DhamTaHub-X. If that is so during the day too, it has no live price here.

## 5. New libraries

The kit has none for secure web connections, and this plugin cannot do without one. **They come only into this plugin. The app gets nothing.** Sizes are those of the packed source code at crates.io.

| Library | For | Licence | Size |
| --- | --- | --- | --- |
| `tungstenite` 0.30 | The live connection (WebSocket) | MIT or Apache-2.0 | 72 KB |
| `ureq` 3 | Web requests: login, list, history | MIT or Apache-2.0 | 214 KB |
| `native-tls` 0.2 | Encryption, by Windows itself | MIT or Apache-2.0 | 30 KB |
| `zip` 9 | Unpacks the list of symbols. The app has it already | MIT | 266 KB |
| `sha2` 0.10 | The checksum of the login. In every plugin already | MIT or Apache-2.0 | small |

- With everything they need, that is 63 packages on Windows, some of which every plugin has already. All have permissive licences.
- **Recommended: the encryption of Windows.** It is kept up to date by Windows and trusts the same certificates as the browser. The other way is `rustls`, as in the app itself: 66 packages, with the encryption inside the program.
- The finished program will be larger than the 0.6 MB of the DhamTaHub-X plugin. How much is known only after the build.

## 6. Files

| File | Change |
| --- | --- |
| `broker-plugins/definedge/` | New: `broker.json`, `Cargo.toml`, `Cargo.lock`, `src/` (login, list and names, live prices, history), `tests/` |
| `.github/workflows/rust-cargo-ci.yml` | One line more in the Linux and in the Windows job |
| `docs/ADD_A_BROKER.md`, the design, a new change record, the notes | Brought up to date |

Not touched: `src/`, `src-tauri-shell/`, `crates/`, the messages, DhamTaHub-X, AmiBroker and every database.

## 7. Tests without a login

A simulated Definedge on this PC, written for the tests: login, list, history and live connection. The finished plugin knows only Definedge's real addresses. A second small program, used only by the tests, takes others, so nobody can lead the real one elsewhere.

1. Login: right, wrong secret, wrong one-time password, cancelled, empty fields with kept values, ended at 05:30, ended by another program.
2. No part of a key in any text or file.
3. Names: the table of section 4, `BSE:RELIANCE`, `M&M`, a debt line, a renamed share, a damaged or old list.
4. Prices: only changes are sent, the first message is not handed over, volume, an index without volume, unknown forms of time, a time ahead.
5. A break, silence for 30 seconds, a refused login while live, stop within 3 seconds, 500 symbols.
6. History: two requests for a long period, nothing there, "too many", a wrong line, daily bars refused.
7. The checking tool with the simulated Definedge, `rustfmt`, `clippy`, and the tests of the kit and the host.

Not covered: the encryption and everything that only the real Definedge can show.

## 8. The live test, by the owner

On a trading day after 28 December 2026, while the market is open, **on a day when DhamTaHub-X does not need Definedge**. About 30 minutes. The owner types the login. On a copy of the database.

1. The checking tool with `NSE:RELIANCE`, `BSE:RELIANCE` and `NSE_INDEX:NIFTY`. All pass, but the daily history.
2. Time: the newest price is a few seconds old at most, not 5 hours 30 minutes off.
3. Price and volume of the day of two shares, against Definedge's own screen.
4. **The time of a 1-minute bar:** the first of a day has to be 09:15, not 09:16. It is not documented whether Definedge writes the start or the end. If it is the end, the plugin is corrected by one minute.
5. In the app: a small watchlist, Connect, and the 5-minute bars of two shares after 15 minutes, against Definedge's chart.
6. Network off for a minute: the break is named, and the app connects again.
7. `INDIAVIX`: does a price come?
8. Log in to DhamTaHub-X while the plugin is live: the app has to say that the login has ended, and not go on in silence.
9. The next morning: Connect says that the login has ended, and a new login works.

## 9. What the owner decides

| # | Question | Recommended |
| --- | --- | --- |
| 1 | Build it as described? Knowing section 1 | Yes, if there are days on which EOD Chart may have the Definedge login. If AmiBroker needs it on every trading day, the DhamTaHub-X plugin serves better, or Dhan first |
| 2 | May the app keep the API token and secret, encrypted? | Yes. Then only the one-time password is typed each morning |
| 3 | The libraries of section 5, with the encryption of Windows? | Yes |

A yes to these covers the code, its tests, compiling them, and the plugin's own folder in `release/broker-plugins/definedge`. A push, a pull request, the start of the app for a test, and a merge are asked for one by one, as always.

## 10. Risks

| Risk | What is done |
| --- | --- |
| A login here stops AmiBroker in the middle of a day | The login help says it. The owner chooses the day |
| `ft` has another form, or is not the exchange's own time | Nothing is guessed: no price is handed over, and the user is told. The live test shows the form |
| Bars are one minute off | Point 4 of the live test, before any history goes into a database |
| The secret limit of requests | One request at a time. Step 6, which fills gaps for many symbols, needs this measured first |
| History blocks other questions in the kit for up to 55 seconds | Known since the DhamTaHub-X plugin. For step 6 |
| Definedge changes its list or its messages | An unknown form gives an error and no wrong price |
| Windows or a virus scanner warns of the unsigned program | As with every plugin. The guide says so |
