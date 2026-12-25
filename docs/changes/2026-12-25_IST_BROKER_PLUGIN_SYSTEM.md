# Broker plugins: install, approve, start and stop, with a sample broker — 25 December 2026 IST

Step 2 of the [Broker design](../plans/2026-12-25_IST_BROKER_SECTION_DESIGN.md), on the owner's word. On the branch `claude/broker-step2-plugin-system`, in [PR #377](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/377), merged on `main @ ce793993`, 25 December 2026. Rust only.

**Nothing in the app used it when this was written.** The page **Settings > Brokers** came with [step 3](2026-12-25_IST_BROKER_SETTINGS_AND_LOGIN.md). No real broker is connected.

## What it is

| Part | Where | What it does |
| --- | --- | --- |
| The rules | `crates/eod-plugin-sdk/src/broker.rs` | `broker.json` and the messages between the app and a broker program, version 1 |
| The app's side | `crates/eod-broker-host/` | Reads a plugin folder, installs, approves, switches, starts, stops and removes |
| Sample broker | `broker-plugins/sample-broker/` | A program with made-up prices, for tests and as an example |
| Build script | `scripts/Build-EOD-BrokerPlugin.ps1` | Builds a plugin into `release/broker-plugins/<name>` |

## How it behaves

- **Everything starts switched off:** the section, and each new or replaced broker.
- **Approval is for exact files.** Installing copies what was shown, compares the copy, and keeps its fingerprint. When a file has changed, is added or is gone, the broker does not start until it is added again. Links in the folder are refused.
- **A running broker cannot be replaced, removed or started a second time**, also from another window of the app.
- **The program runs beside the app,** without a window, and in a folder of its own, not among its installed files.
- **It ends with the app.** On Windows also when the app is killed and the program does not react. On Linux and macOS it has to notice that its input ended, as the rules say.
- **A bad program does not harm the app.** One that is silent, crashes, sends rubbish, sends one endless line, sends too much, does not read or does not stop is told with a reason, waits, or is ended. No price is dropped.
- **Logins** are hidden when a message is printed. No error repeats a line of a program, and its error output is not read.
- **No order.** The contract has no message for one. A broker may say that it offers trading; the app can only show that.
- A plugin folder of DhamTaHub-X is refused with the reason.

## The sample broker

- Shares `S0001` to `S2000` and the index `SAMPLEINDEX`, all on the exchange `SAMPLE`. Only exact names are known.
- Login: any user name and any PIN but `0000`. The user name `otp` is also asked for a one-time password, `123456`.
- One price a second for each symbol, the day's volume (none for the index), and 1-minute and daily bars that agree with the live prices.

Built on 25 December 2026, `release/broker-plugins/sample-broker/eod-broker-sample.exe`, 428 KB, SHA-256 `44D3A1AB300097FC8393F9F96FEB603239B57053CD6BA6C0059ECE3AFDE991C1`. It is not in Git and not in the app's portable build.

## Different from the design

- The app's side is a crate of its own, `crates/eod-broker-host`, not a folder in `src-tauri-shell`. So its tests run in seconds and with little memory. The desktop shell could not be tested on this PC on the same day for lack of memory. Step 3 connects the two.
- Version 1 has a few more messages than the table in the design: the answers to a question and to a login page, and `skipped` and `deleteSecret`. No plugin exists yet that would have to change.

## Not done here, as planned

- The page in Settings, the login form and the encrypted login: step 3.
- Prices into the live feed, connecting again after a break, and gaps: step 4.
- The plugin for DhamTaHub-X: step 5.

## Checks

- Contract: 12 tests of the SDK, 6 of them new: PASS.
- The app's side: 13 tests PASS, among them a program for each kind of misbehaviour, and an app that is killed. One more is only a helper of that test.
- Sample broker: 5 tests PASS, from installing to stopping. 2,000 symbols arrive each second.
- `rustfmt --check`: PASS. The desktop shell compiles with the longer contract: PASS.
- GitHub, for `ac73a386`: all eight checks PASS. The tests above ran on Windows (x64 and ARM), macOS and Linux (x64 and ARM). The killed app is a test for Windows only.
- Not run: the application, because nothing in it uses this yet.

**Found by the tests and repaired:** Windows lets the folder of a running program be moved, so it did not stop a running broker from being removed. A lock does that now.

**Repaired after the first run on GitHub:** the tests looked for their test program in a folder that a newer Cargo does not use. Cargo now tells them where it is. The broker code did not change.

## Risks

- The approval shows which program runs, not that it is safe. A broker program has the user's own rights.
- The program is not signed, so Windows or a virus scanner may stop it.

Backup, in this worktree's `backups`: `pre_opencode_changes_20261225_170001_broker_step2_plugin_system`. **Recovery:** revert the commit. No stored data and no setting has a new form.
