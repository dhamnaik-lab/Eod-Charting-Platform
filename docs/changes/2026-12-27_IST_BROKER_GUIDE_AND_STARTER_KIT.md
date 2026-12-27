# A guide and a starter kit for new brokers — 27 December 2026 IST

The first part of step 5 of the [Broker design](../plans/2026-12-25_IST_BROKER_SECTION_DESIGN.md), on the owner's word. Written on the branch `claude/broker-plugin-setup-c3da1d`, from `main @ 1bfc453f`.

**The application is not changed, and no rebuild is needed. No real broker was tried.**

## The owner's correction

The design had one plugin, which takes its prices from DhamTaHub-X. The owner corrected this on 27 December 2026: **each broker gets a plugin of its own that talks to it directly. EOD Chart is standalone, and DhamTaHub-X is a separate application.**

The documents were changed several times that day. In the end the owner decided: a plugin for the API of DhamTaHub-X is an **optional extra** beside the direct brokers, because one login there can serve several applications. It is written in [PR #422](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/422). Both designs say so: section 10 of the Broker design, and the [design of the SDK](../plans/2026-12-27_IST_EOD_CHART_SDK_DESIGN.md), which was written the same day. This does not change the code of this record.

## What there is now

| Part | Where | What it does |
| --- | --- | --- |
| Guide | [ADD_A_BROKER.md](../ADD_A_BROKER.md) | For users who add a plugin, and for developers who write one, also in another language |
| Starter | `broker-plugins/starter/` | A plugin that starts and answers. Five places marked `TODO` are to be filled in |
| Kit | `crates/eod-broker-kit/` | The plugin's side of the messages: their order, the login's questions, long answers in parts, no price after the end, and the end of the program |
| Checking tool | `crates/eod-broker-check/` | Runs a plugin as the app does and prints what is right and wrong, with the reason |
| New plugin | `scripts/New-EOD-BrokerPlugin.ps1` | Copies the starter under a new name. Never overwrites a folder |
| Check | `scripts/Check-EOD-BrokerPlugin.ps1` | Starts the checking tool |

The checking tool looks at 14 things: the folder, the start, no prices before the login, the login, the kept login in a new start, exact symbol names, the connection, the live prices (their time, order, volume and signs of life), the end of the prices, 1-minute and daily history, valid messages, no part of the login in a text, and the end of the program.

## Choices that were made here

1. **The kit is a crate of its own.** Otherwise each broker would have its own copy of the same code, about 600 lines, and a repair would have to be made in each.
2. **The checking tool does not log out.** That could end the user's login elsewhere. It says nothing about a broker's `log_out`.
3. **It uses nothing of the app:** no database, no saved login. It installs the plugin into a temporary folder that is deleted afterwards.
4. **The sample broker is not changed.** It speaks the messages without the kit, so it shows each of them.
5. In `crates/eod-broker-host`, `BrowserReturn` with its two functions and `login_page_host` are public now, so that the checking tool uses the app's own code for a login page. Nothing in them is changed.

No library is new for the project. The checking tool uses one more part of the `windows` library, to hide what is typed.

## Checks

On the owner's PC, with made-up brokers only:

- Checking tool: 11 tests PASS. A broker that keeps the rules passes, and nine broken rules are each found with the right reason.
- Kit: 5 tests PASS, among them a one-time password, a login page in the browser, and a program that ends although its broker does not answer.
- Starter: 1 test PASS. A plugin made from it with the script compiles and passes the same test; it was deleted again.
- The app's side (`crates/eod-broker-host`): 42 tests PASS. Sample broker: 14 tests PASS.
- The checking tool on the built sample broker 1.2.0, through its script: 14 of 14 PASS.
- `rustfmt --edition 2021 --check` on the 12 changed and new Rust files: PASS.
- `scripts/validate-change.ps1 -Profile docs`: FAIL, for an older reason only. `HANDOFF.md` names a file under `tmp/` that exists only in the main folder, not in a worktree.
- **Not run:** the build script for a new plugin, because a release build needs the owner's approval; GitHub; the application; Linux and macOS.

**Seen on this PC:** the first start of a freshly copied test program took 6 to 7 seconds outside the checking tool too, and 0.1 seconds the second time. Probably the virus scanner looks at it first. Because of that, the 11 tests of the checking tool take about 70 seconds here.

## Risks

- **The first real broker may show that the kit lacks something.** It was only tried with made-up ones.
- The checking tool cannot see whether a plugin is safe, or whether its prices are the right ones.
- If the checking tool is ended with Ctrl+C while a secret is typed, the terminal may go on hiding what is typed. Open a new one then.

Backup, in this worktree's `backups`: `pre_opencode_changes_20261227_132416_broker_guide_starter_kit`. **Recovery:** revert the commit. No stored data and no setting has a new form.
