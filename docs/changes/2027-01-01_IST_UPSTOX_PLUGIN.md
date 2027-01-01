# The broker plugin for Upstox — 1 January 2027 IST

Phase 1 of the owner's design "Several brokers at once" of 31 December 2026: a plugin for Upstox that runs alone. It is meant for the scanner and for watching many symbols. Ticks, seconds, futures and options stay with Definedge.

**The application is not changed, and no rebuild of it is needed. The plugin was tried with a simulated Upstox, and its login once with the real one: see below. No real price was used yet.**

**Upstox allows its data for your own use only,** and not for other users of an app, free or paid ([policy](https://upstox.com/developer/api-documentation/api-usage-policy/)). Ask Upstox before TickAnvil with this plugin goes to anybody else.

## What there is now

`broker-plugins/upstox/`, version 0.1.0, gives shares and indices of NSE and BSE, live prices with the volume of the day, and 1-minute and daily history. There is no order in it.

| File | What it does |
| --- | --- |
| `src/lib.rs` | The login, and what the kit asks for |
| `src/token.rs` | Reads from the token when it ends |
| `src/web.rs` | Requests, one each second, and the pauses after "too many" |
| `src/list.rs` | Upstox's lists, and which line is which symbol of the app |
| `src/live.rs` | The connection for live prices |
| `src/messages.rs` | The parts of Upstox's live messages that are read |
| `src/history.rs` | 1-minute and daily bars |
| `src/time.rs` | Days in India to UTC and back |
| `src/main.rs` | The program, with Upstox's real addresses. Nothing outside can change them |
| `tests/` | A simulated Upstox, and the checking tool with it |

Its tests are in `.github/workflows/rust-cargo-ci.yml`, beside those of Definedge.

**New libraries, only in this plugin:** `prost` 0.14 for the live messages, and what it needs (`prost-derive`, `itertools`, `either`, `anyhow`). `flate2` for the lists is there already through the Definedge plugin. All others are those of Definedge, in the same versions.

## How it works

- **Login:** one field, the Analytics Token. It can only read, lasts a year, and there is one for each account. The plugin asks Upstox at each login whether the token is still good. The app keeps it encrypted.
- **The first real login failed, on 2 January 2027:** "Upstox gave no address for live prices that can be used." Upstox took the request, and the plugin did not take the answer. The address has two names, `authorized_redirect_uri` and the older `authorizedRedirectUri`. The plugin refused an answer with both, which the sample of Upstox's older document has. Now it reads both, and the message says whether the form or the address is wrong. **Not seen in the real answer yet:** the next login with the real Upstox shows whether this was the cause.
- **Symbols:** by Upstox's `instrument_key`. The names of the five big indices are the pairs of the Definedge plugin. What cannot be told apart is left out and counted in `symbols.json`, in the plugin's own folder. The list is loaded once a day.
- **Live prices:** up to 2,000 symbols in the mode `full`, over one connection. The first values of a symbol can be old, so they are only remembered, as in the Definedge plugin: a quiet symbol shows no live price until it moves.
- **Past minutes:** 30 days back. It is one number, `MINUTE_DAYS` in `src/lib.rs`. Upstox has them since January 2022.
- **Past days:** since January 2000.
- **Requests:** one each second. That keeps to all limits of Upstox (50 a second, 500 a minute, 2,000 in 30 minutes), also over a new start, and leaves a tenth for other programs of the same user. After "too many" (HTTP 429) it pauses. A request whose turn would come too late is refused at once with that reason (2 January 2027): before, new live prices could wait up to 40 seconds behind such a pause, and the app ended the plugin after 10.

## Different from the design

1. **The first loading takes longer.** A new symbol needs about 5 or 6 requests and not 3, because Upstox gives at most ten years of days at a time. At one each second, 500 symbols need about 45 minutes and 2,000 about 3 hours. Live prices do not wait for it.
2. **The days of NSE are called adjusted for splits and bonuses, those of BSE are not.** Upstox's document is silent. Upstox itself says on its community page that past prices are adjusted, with a share of NSE as the example. At Definedge the days of BSE turned out not to be. Nobody has compared either at Upstox.
3. **What the volume counts is "not known".** Upstox's document speaks of "contracts", also for shares.
4. **The address for live prices is only used when it is below `upstox.com`** and encrypted.

## Checks

| Check | Result |
| --- | --- |
| 45 tests of the plugin: 20 of its parts, 23 with a simulated Upstox, 2 with the checking tool | PASS, on Windows, 2 January 2027. The ones for the pause and for the two names failed before their corrections. The first 43 passed on Linux too |
| Five faults put in on purpose, one after another | Each is found by a test |
| 2,000 symbols at once, in 20 groups; 2,001 are refused | PASS |
| A made-up list of 110,000 lines, as long as the real one | Read in 0.2 seconds, in a release build |
| The live messages, by the numbers in Upstox's own `.proto` file | PASS, with a message written by hand |
| Clippy, and `rustfmt --edition 2021 --check` | PASS, no warning |
| `what_was_typed_is_in_no_answer_no_error_and_no_file`, an older test of `crates/eod-broker-host` | FAILED once by chance on Windows, 2 January 2027: it looked for the digits `4711` also in the fingerprint of the files. Corrected in `tests/desk.rs`; only the test is changed |
| Windows and macOS | By GitHub, in the draft pull request |
| The plugin's folder, and `scripts/Check-TickAnvil-BrokerPlugin.ps1` without a login | PASS, on the owner's PC, 2 January 2027 |
| The same with the real token | FAIL at the login with `f8dc9139`. To be run again with the correction |
| Real prices, the real lists, the real history, the application | NOT RUN |

## The live test, for the owner

Use a **new, separate database**. Disconnect Definedge first: one feed runs at a time. Type the token only into the app or the checking tool, never in a chat.

| Step | Expected |
| --- | --- |
| 1. Checking tool without a login | No `FAIL` |
| 2. Checking tool with the token, while the market is open: `-LogIn -Symbols NSE:RELIANCE,BSE:RELIANCE,NSE_INDEX:NIFTY` | No `FAIL`, and prices for 3 of 3 symbols |
| 3. Settings > Brokers > Add broker plugin, then the token in Database Settings | "Logged in", no one-time password |
| 4. Connect a watchlist of 50 shares and 3 indices | 53 symbols, none unknown |
| 5. Compare 5 shares with Upstox's own screen | The same price, time and volume of the day |
| 6. After 15 minutes, compare the 5-minute chart of 2 shares with Upstox's | Equal, apart from small differences in high and low. Leave out the bar in which you connected |
| 7. The first and last past minute of a day | 09:15 and 15:29, or later with the closing auction |
| 8. Connect in the morning: are yesterday's minutes complete? | Yes. If not, Upstox gives a finished day later than thought |
| 9. Daily chart of `NSE:TCS` and `BSE:TCS` around 31 May 2018 (bonus) | No halving where the chart says "adjusted". Write down what `BSE:TCS` does |
| 10. A share with a split or bonus in the last 30 days, in minutes | Write down whether the older minutes are adjusted too |
| 11. Network off for a minute | A gap is named, then connected again |
| 12. 500 symbols; write down the time between two saves | The real number behind the estimate of 14 minutes, for phase 2 |

## Risks

- The simulated Upstox was written from its documents. A misunderstanding would be in both.
- **Two live connections for each user.** TickAnvil Mobile or another program with the same account takes one of them. A third one is refused, and the message says so.
- **On Upstox's community page, users report that live prices were refused (HTTP 403) with an Analytics Token.** This is from the titles of two posts of other users; the posts themselves could not be read. If that happens, the message of the plugin has "HTTP 403" in it, and only Upstox can change it.
- **Upstox's past minutes may be adjusted after a split.** The app takes minutes as they were traded. It concerns only shares with a split or bonus in the days that are loaded.
- Many symbols are still saved slowly by the app. That is phase 2, not this plugin.
- With more than 20 symbols, a chart can say "Feed on" in place of "Live" (`LISTED_SYMBOLS` in `live_feed_session.rs`). It was so before, and is not changed here.
- The program is not signed. Its first start can be slow.

**Backup:** none for the first commit, the backup script runs on Windows only. For the corrections of 2 January 2027: `pre_opencode_changes_20270102_005427_upstox_wait_deadline` and `pre_opencode_changes_20270102_012600_upstox_both_address_names`, in the worktree. No existing source file was changed, only documents and the workflow. **Recovery:** revert the commit. No stored data and no setting has a new form.
