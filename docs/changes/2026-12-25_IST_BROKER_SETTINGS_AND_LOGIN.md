# Settings > Brokers, the login form and the encrypted login — 25 December 2026 IST

Step 3 of the [Broker design](../plans/2026-12-25_IST_BROKER_SECTION_DESIGN.md), on the owner's word. Written on the branch `claude/broker-step3-settings-login-d5f42d`, in [PR #379](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/379), on top of step 2 ([PR #377](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/377)). Neither was merged when this was written.

**Not tested in the application.** The owner has to rebuild it first. No real broker is connected, and there are no live prices from a broker yet.

## What you see

**Settings > Brokers** is a new page, also in the Settings menu. It is empty and switched off at first.

- **Add broker plugin…** picks a folder and shows a window with the name, version, publisher, what it offers and the fingerprint. The window says that a plugin is a program with your own rights on this PC. **Approve and add** installs it, switched off.
- Each broker has its switch, its login and **Remove…**. A problem is named in plain words.
- **Log in…** opens one form for all brokers, drawn from the fields the plugin names. It can ask for more, such as a one-time password, or send you to the broker's page in your browser.
- **Log out** tells the broker. **Forget login…** only deletes the login from this PC.
- The **Trading API** switch is shown, off and locked: "Not available in this version".
- Every change applies at once, without **Save Changes**.

## How it behaves

- **A broker's program runs only while you log in or out.** It ends after that, and also when you cancel, close Settings, switch the broker or the section off, or close the app. Nothing starts when the app starts.
- **A saved login is tried first.** Only when the broker does not accept it, the form comes. To use another login, choose **Forget login…** first.
- **On Windows a login is encrypted** for your Windows user, in one file for each broker. Under the name of another broker the file does not open. **On Linux and macOS** nothing is written: the login is kept until the app is closed.
- **No text of a login leaves its way.** It goes to the broker's program and into its encrypted file. If a broker repeats a PIN or a key in a message, the app shows `***` there. Values shorter than three signs are not replaced. What stands in a field that the plugin does not mark as secret, such as a user name, is not hidden.
- **New files for an installed broker get its saved login.** The approval window says so, and names the broker that is replaced.
- **The browser** is opened only for an `https` page, or for a page on this PC. The app listens on this PC for the way back only during such a login.
- Brokers are kept in `%LOCALAPPDATA%\com.eodchart.tauri.shell\brokers`. An isolated test profile (`EOD_CHART_PROFILE_DIR`) has brokers of its own, so a test cannot touch the real ones.

## Where it is

| Part | Where |
| --- | --- |
| What the page does, and the logins | new `desk.rs`, `logins.rs`, `browser.rs` in `crates/eod-broker-host/src` |
| The desktop commands | new `src-tauri-shell/src/brokers.rs`, and `main.rs` |
| The page and its windows | new `src/features/brokers/` |
| The way between them | `src/platform/`, `src/types/desktop.ts` |

`eod-broker-host` is now a part of the app. No library is new; two more parts of the `windows` library are used.

The sample broker is version 1.1.0. For the user name `browser` it opens a page in your browser, so that this way can be tried too.

## For step 4

- **Connect** has to start the program with the saved login. A broker that keeps nothing must log in again then, or its program must go on after the login.
- A broker can send a new key at any time while it is connected. It has to be saved then too.

## Checks

- The app's side (`crates/eod-broker-host`): 29 tests PASS, 16 of them new.
- Sample broker: 10 tests PASS, 5 of them new. They go the whole way on the page's side: approve, switch, log in, wrong PIN, one-time password, browser, log out, forget, replace, remove, and a restart of the app.
- One test looks for a typed PIN in every answer, every error and every file: it is in none.
- Typecheck: PASS. Whole renderer test suite: 4,365 tests pass, 1 skipped.
- `rustfmt --check` on every changed Rust file: PASS.
- The app compiles with the India plugins and without them: PASS. The compiler warns about one unused function in `event_date_identity.rs`; that file was not changed here.
- The page was clicked through in a browser, with made-up answers in the place of the app: PASS. A change on this page does not jump back to another page, so the older fault of the Settings window does not disturb it.
- **Not run:** the application, and the tests of `src-tauri-shell`. The parts for Linux and macOS were not compiled here. GitHub does both, but only for a pull request into `main`: PR #379 points to the branch of step 2 until PR #377 is merged.

## Checks for the owner after a rebuild

The sample broker is built: `release/broker-plugins/sample-broker` in this worktree (`eod-broker-sample.exe`, SHA-256 `44ECBBD9D2EEE6A9F7B8D0E08386480F9AD950B7144F72EA02C88D9199480B54`). To build it again: `scripts/Build-EOD-BrokerPlugin.ps1 -Name sample-broker -Mode Run`.

1. Open **Settings > Brokers**. Expect: the switch is off, and "No broker is installed."
2. Choose **Add broker plugin…** and pick the folder above. Expect the approval window. Choose **Approve and add**. Expect the broker in the list, switched off.
3. Switch on **Brokers** and **Enabled**, and choose **Log in…**. Type any user name and the PIN `0000`. Expect a refusal without the PIN in it. Type another PIN. Expect "You are logged in."
4. Close the app and open it again. Expect both switches as they were, "Saved on this PC", and no `eod-broker-sample.exe` in the Task Manager.
5. Choose **Forget login…**, then log in as `otp`. Expect the question for a one-time password. It is `123456`.
6. Choose **Forget login…**, then log in as `browser`. Expect a page in your browser that says you can close it, and "You are logged in." in the app.
7. Choose **Log in…** after **Forget login…**, and leave the form open. Expect `eod-broker-sample.exe` in the Task Manager. Close the app. Expect it to be gone.
8. Choose **Remove…**. Expect an empty list.
9. Open a chart and the Scanner. Expect everything as before.

## Risks

- The approval shows which program runs, not that it is safe. A bad plugin could misuse the login it gets.
- The program is not signed, so Windows or a virus scanner may stop it.
- A program that runs as your Windows user can open the encrypted login, as with every app that uses this protection of Windows.

Backup, in this worktree's `backups`: `pre_opencode_changes_20261225_174443_broker_step3_settings_login`. **Recovery:** revert the commit. No stored data and no setting of the app has a new form. The folder `brokers` named above can be deleted.
