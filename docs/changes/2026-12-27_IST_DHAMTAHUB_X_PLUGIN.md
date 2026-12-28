# The broker plugin for DhamTaHub-X — 27 December 2026 IST

Part 2 of step 5 of the [Broker design](../plans/2026-12-25_IST_BROKER_SECTION_DESIGN.md). **It is an optional extra, by the owner's decision of 27 December 2026.** EOD Chart is standalone, and its direct broker plugins are the main way. This plugin lets one login in DhamTaHub-X serve AmiBroker and this app at the same time. Written on the branch `claude/broker-dhamtahub-x-plugin-e81e3b`, on top of [PR #419](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/419), which is merged by now, `main @ 75a9da52`. In the draft [PR #422](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/422).

**The application is not changed, and no rebuild is needed. The plugin was tried with a simulated DhamTaHub-X only, not with the real one.**

## What there is now

`broker-plugins/dhamtahub-x/` takes symbols, live prices and history from DhamTaHub-X on the same PC and hands them to EOD Chart. It gives data only. There is no order in it, and DhamTaHub-X offers none to other apps.

| File | What it does |
| --- | --- |
| `src/main.rs` | The login, the lines of live prices, history |
| `src/hub.rs` | The web requests to `127.0.0.1`, and the messages when something is wrong |
| `src/names.rs` | Which name of DhamTaHub-X is which symbol of the app |
| `src/time.rs` | Indian time to UTC and back |
| `tests/` | A simulated DhamTaHub-X, and the checking tool with it |

Built once, as approved: `release/broker-plugins/dhamtahub-x` in the worktree `broker-dhamtahub-x-plugin-e81e3b`, version 0.1.0, 0.6 MB. SHA-256 of `eod-broker-dhamtahub-x.exe`: `27CF70C8BA530F27AC9FB7071154C3A05130C73EBE0D1657E04565DEBAFD748D`.

**No library is new.** The requests are written by hand, as HTTP/1.0, so that the answer is not sent in chunks. `serde` and `serde_json` are now named by the plugin itself. They are in every plugin already, through the messages of the app. The kit and the contract are not changed.

## Choices that were made here

1. **`ready` says 5,000 symbols.** That is the most that any broker of DhamTaHub-X allows, and the most names in one request there. The real limit is known only after the login. The plugin reads it when the app looks up the symbols, and refuses there with a clear reason: "Definedge allows 500 live symbols at once, and this watchlist has more." The Brokers page itself shows 5,000. The symbols of AmiBroker and of the DhamTaHub-X window count too; when only they fill the limit, DhamTaHub-X refuses the connection and its own words are shown.
2. **When DhamTaHub-X is closed, the kept key still counts as a login.** Connect then says "DhamTaHub-X does not answer. Open it, …". Otherwise the app would say that the login has ended, which is not true. A wrong key is refused at once. A side effect: **Log in…** says that you are logged in, also while DhamTaHub-X is closed. After a change of the port, choose **Forget login…** first.
3. **A volume of 0 is handed over as "no volume".** DhamTaHub-X writes 0 for an index and for a broker that sends none.
4. **When DhamTaHub-X loses its broker, that is a break** and the app records a gap. The app then connects again by its own rule. At a start, the plugin waits up to 8 seconds for the broker there.
5. **Nothing is rounded.** A price with more than 8 decimals cannot be carried by the contract. It is left out, and the user is told once. Definedge's prices are not expected to have so many.
6. **An impossible bar of history is left out,** such as one with a high below its open. The app would refuse the whole answer because of it.

## How symbols are named

A request to DhamTaHub-X has a name and no exchange. When several have the same name, it takes an index before a share, and NSE before BSE. So the plugin loads both lists without an exchange and says "known" only when the very name leads to the very symbol.

Compared on 27 December 2026: Definedge's list of 24 December, as DhamTaHub-X keeps it on this PC, with the symbols of the app's database. Both were only read. The comparison was made with a script that follows the same rules, not with the plugin.

| Exchange in the app | Known | What was found |
| --- | --- | --- |
| `NSE` | 3,306 of 5,478 active ones | All have the same ISIN. Most of the others are bonds and treasury bills, which DhamTaHub-X leaves out. 46 are shares or rights that Definedge does not have by that name. `M&M` is `M-M` in a request, and is found |
| `NSE_INDEX` | 47 of 178 | `NIFTY`, `BANKNIFTY`, `FINNIFTY`, `MIDCPNIFTY` and `INDIAVIX` are the same in both. The app writes the others without spaces (`NIFTYIT` for `NIFTY IT`), so spaces do not count for an index. The rest have other names there and are not known |
| `BSE` | 2,371 of 22,836 | Those that are only on BSE. The security codes agree wherever the app has one |
| `BSE_INDEX` | 10 of 189 | Among them `SENSEX` and `BANKEX` |

- **A share that is on both exchanges can only come from NSE.** For 2,742 BSE symbols DhamTaHub-X would send the prices of NSE. They are not known here. To change that, DhamTaHub-X needs a way to ask for an exchange.
- **Funds with the name of an index are not known.** `NSE:INFRA`, `NSE:ENERGY`, `NSE:MIDCAP` and `NSE:MID150` would get the prices of an index of BSE.
- Another broker in DhamTaHub-X can have other names. Then fewer symbols are known, and none is a wrong one, because the exchange and the name both come from its list.

## Checks

On the owner's PC:

- Plugin: 32 tests PASS, 4 of them the same two about times, which are counted again in each test program. They cover the login, a wrong key, a removed key, DhamTaHub-X not open, another program on the port, no broker, a broker that is not connected, too many symbols, a refusal, exact names, digits, times and volume, unknown lines, a lost connection without connecting again, 30 seconds without a line, a server that does not answer, the end while it hangs, history, and 15,000 prices in 3 seconds.
- Checking tool with the simulated DhamTaHub-X: 14 of 14 PASS, as a part of the tests.
- Checking tool on the built plugin, without a login: 5 PASS, 0 FAIL, 1 not checked.
- The web server that DhamTaHub-X uses (Kestrel), in a small program outside the repository with the same settings: a wrong key, 9,000 symbols, one request for 5,000 symbols, live lines and 40,000 bars came through.
- `rustfmt --edition 2021 --check` on the 7 Rust files: PASS. Clippy: no warning.
- `scripts/validate-change.ps1 -Profile docs`: FAIL, for an older reason only. `HANDOFF.md` names a file under `tmp/` that exists only in the main folder, not in a worktree.
- GitHub, on 27 December 2026: all eight checks PASS, with the tests of this plugin on Linux, Windows and macOS.
- **Not tested:** the real DhamTaHub-X, a real key, real prices, and this plugin in the application.

## Found on the way, not changed

1. **The app stops trying after about two minutes.** Five failures within 10 minutes end the feed: that is about 118 seconds when DhamTaHub-X stays closed. Check 7 of the Broker design had two minutes, which is too long. It says one minute now.
2. **The first price after Connect can be an old one.** DhamTaHub-X sends the last known price at once, with its own time. Before the market opens, that is a price of the last trading day. The app may then build the bar of that old minute anew from this one price. This concerns every broker, and belongs to the rule for incomplete minutes in step 6.
3. **The limit of symbols can depend on the login.** The contract has a place for it only before the login. A field in `loginState` would be better, and it is easier to add before the SDK is given to anyone.
4. **History blocks other questions** in the kit until it is there, up to 55 seconds here. Live prices go on, but a "stop the prices" waits. To be looked at in step 6, when the app begins to ask for history.
5. **Dhan in DhamTaHub-X:** when Dhan sends no trade time, DhamTaHub-X fills in the time of the PC. The rule here is the exchange's own time only. This does not concern Definedge.

## The live test, for the owner

**Not on Monday, 28 December 2026.** Use a trading day after it, with the market open. The portable app of the main folder, built on 27 December, has the Brokers page.

1. In **DhamTaHub-X**: log in to Definedge as usual. Open **Settings**, **Other Apps**, switch on **Let other apps connect**, type `EOD Chart`, choose **Add app**, then **Copy key**.
2. In **EOD Chart**: open a **copy** of your database. Make a watchlist of about five: `RELIANCE`, `TCS`, `M&M` from NSE, and `NIFTY`, `BANKNIFTY` from NSE_INDEX.
3. **Settings**, **Brokers**, **Add broker plugin…**. Pick this folder and choose **Approve and add**:
   `E:\TA Projects\EOD Charting Platform\.claude\worktrees\broker-dhamtahub-x-plugin-e81e3b\release\broker-plugins\dhamtahub-x`
4. Switch on **Brokers** and **Enabled**. Choose **Log in…**, paste the key, and leave the port empty.
5. Tick **Use for live prices**, pick the watchlist, choose **Connect**. Expect "Connected" within 10 seconds and no unknown symbol.
6. After 15 minutes, compare the last price and the 5-minute bars of two shares with DhamTaHub-X or AmiBroker. Leave out the bar in which you connected. Small differences in high and low are normal.
7. Close DhamTaHub-X for **one** minute and open it again. Expect a gap in the status, and then "Connected" again.
8. Choose **Disconnect**. Expect no `eod-broker-dhamtahub-x.exe` in the Task Manager.

Never send the key to anyone, also not in a chat. If it was seen, remove the app in DhamTaHub-X and add it again.

## Risks

- The simulated DhamTaHub-X was written from the code of the real one. A misunderstanding would be in both, and only the live test shows it.
- Whoever has the key can read prices from DhamTaHub-X on this PC. The app encrypts it on Windows.
- The program is not signed. The first start can take 6 to 7 seconds on this PC.

Backup, in this worktree's `backups`: `pre_opencode_changes_20261227_162209_dhamtahub-x-plugin`. **Recovery:** revert the commit. No stored data and no setting has a new form.
