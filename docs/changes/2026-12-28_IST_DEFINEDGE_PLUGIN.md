# The broker plugin for Definedge — 28 December 2026 IST

The first plugin that talks to a broker directly. It follows its [plan](../plans/2026-12-28_IST_DEFINEDGE_PLUGIN_PLAN.md), which the owner approved on 28 December 2026.

**Later the same day:** merged in [PR #430](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/430), and the first [live test](2026-12-28_IST_DEFINEDGE_LIVE_TEST.md) with a real login passed.

**The application is not changed, and no rebuild is needed. The plugin was tried with a simulated Definedge only. No real login and no real price was used.**

**A login here ends the API login of every other program of the same user,** such as DhamTaHub-X with AmiBroker. Definedge allows one.

## What there is now

`broker-plugins/definedge/` gives symbols, live prices and 1-minute history. There is no order in it.

| File | What it does |
| --- | --- |
| `src/lib.rs` | The login, and what the kit asks for |
| `src/web.rs` | Requests, one after another, and the pauses after "too many" |
| `src/list.rs` | Definedge's list, and which line is which symbol of the app |
| `src/live.rs` | The connection for live prices |
| `src/history.rs` | 1-minute bars |
| `src/time.rs` | Indian time to UTC and back |
| `src/main.rs` | The program, with Definedge's real addresses. Nothing outside can change them |
| `tests/` | A simulated Definedge, and the checking tool with it |

Built, as approved: `release/broker-plugins/definedge` in the worktree `first-direct-broker-f7d539`, version 0.1.0, 1.9 MB. SHA-256 of `eod-broker-definedge.exe`: `D7D55FBC26F6500C2B8DF36767877C739400A54C33A89E0E85223B6829959AB9`.

**Since then the folder has version 0.2.0,** which also gives its list of symbols ([change record](2026-12-28_IST_SYMBOL_MANAGER.md)). The live test below is the same; the checking tool shows one point more, "Its list of symbols".

**New libraries, only in this plugin:** `tungstenite` 0.30, `ureq` 3.5.2, `native-tls` 0.2, `zip` 9.9.0 and what they need. `sha2` was there before. The encryption is that of Windows.

## Different from the plan

1. **Connect asks Definedge for one price of RELIANCE.** The plan had no request there. But the app always tries the kept login first. If another program had ended it, "Log in…" would have said "logged in" without asking for a one-time password, and only "Forget login…" would have helped.
2. **The checking tool ends at the refused daily history.** So with a login it shows 10 points passed, 1 failed, and leaves out its last three: valid messages, no secret in a text, the end of the program. The plugin's own tests check these three. The tool itself was not changed. It could go on after a refused history; that is a small change for later.
3. The Linux job on GitHub installs `libssl-dev`, which the encryption needs there.

## Checks

| Check | Result |
| --- | --- |
| 30 tests of the plugin, on the final code | PASS |
| Clippy, warnings as errors | PASS |
| `rustfmt --edition 2021 --check` | PASS |
| The checking tool on the built plugin, without a login | PASS, 5 of 5. The login was not checked |
| All active symbols of the app, with a copy of Definedge's real list of 27 December | Known: `NSE` 3,311, `BSE` 5,170, `NSE_INDEX` 48, `BSE_INDEX` 10, as in the plan. No wrong BSE code. 0.5 seconds with reading the list |
| The encryption of Windows, with a small trial program and Definedge's public web page | Works, and refuses an expired and a wrong certificate |

- **Two faults were found by the tests and corrected:** on Windows, the time to wait was set on a copy of the connection and had no effect, so pings came too late and a stop had to be forced; and bars that came twice were taken for an unknown form.
- **Not tested:** the real login, real prices, the real history, and the plugin in the application. Linux and macOS are tested by GitHub in the draft [PR #426](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/426).

## The live test, for the owner

**Not on Monday, 28 December 2026.** A trading day after it, with the market open, when DhamTaHub-X does not need Definedge. About 30 minutes.

1. In a PowerShell window, run the checking tool. Type the token, the secret and the one-time password there, never in a chat:

   ```powershell
   & 'E:\TA Projects\EOD Charting Platform\.claude\worktrees\first-direct-broker-f7d539\scripts\Check-EOD-BrokerPlugin.ps1' -Name definedge -LogIn -Symbols NSE:RELIANCE,BSE:RELIANCE,NSE_INDEX:NIFTY
   ```

   Expect `PASS` everywhere, and one `FAIL` at "The daily history", with the words "adjusted for splits and bonuses". That one is right.
2. In **EOD Chart**, open a **copy** of your database. Make a watchlist: `RELIANCE` and `TCS` from NSE, `RELIANCE` from BSE, `NIFTY` and `INDIAVIX` from NSE_INDEX.
3. **Settings**, **Brokers**, **Add broker plugin…**, pick this folder, **Approve and add**:
   `E:\TA Projects\EOD Charting Platform\.claude\worktrees\first-direct-broker-f7d539\release\broker-plugins\definedge`
4. Switch on **Brokers** and **Enabled**, choose **Log in…**, tick **Use for live prices**, pick the watchlist, **Connect**. Expect "Connected" within 10 seconds. A symbol shows a price when it first moves.
5. Compare price, time and the volume of the day of two shares with Definedge's own screen. Does `INDIAVIX` get a price?
6. After 15 minutes, compare the 5-minute bars of two shares with Definedge's chart. Leave out the bar in which you connected.
7. Switch the network off for one minute. Expect a gap in the status, and then "Connected" again.
8. Log in to Definedge in DhamTaHub-X. Expect that EOD Chart says that the login has ended. It may say so only at the next connection.
9. The next morning: Connect says that the login has ended. **Log in…** with both fields empty asks only for the one-time password.

**Answered on 28 December: the time of a bar is the start of its minute,** by 104 days of real bars. With plugin 0.5.0, daily bars are given, so the `FAIL` named above is gone ([record](2026-12-29_IST_BROKER_BACKFILL.md)). What stood here before:

**Before step 6 of the design (missing bars) is built:** see whether the first 1-minute bar of a day has 09:15 and the last one 15:29. Definedge does not document whether it writes the start or the end of a minute. The checking tool cannot see it.

## Risks

- The simulated Definedge was written from its documents and the example in DhamTaHub-X. A misunderstanding would be in both.
- The form of `ft`, the time of a price, is not documented. If it is not seconds since 1970, no price comes and a note says so.
- A quiet symbol shows no live price until it moves, on purpose.
- The program is not signed. Its first start can be slow.

Backups, in this worktree's `backups`: `pre_opencode_changes_20261228_020124_definedge_plugin_plan` and `pre_opencode_changes_20261228_021641_definedge_plugin_docs`. The inventory and the architecture note have one of their own, `definedge_plugin_docs_2`. **Recovery:** revert the commit. No stored data and no setting has a new form.
