# The symbol list of a broker plugin — 28 December 2026 IST

Step 3 of the [plan for Database Settings and the Symbol Manager](../plans/2026-12-28_IST_DATABASE_SETTINGS_AND_SYMBOL_MANAGER_PLAN.md), on the owner's word.

**The user sees nothing new yet.** The application does not ask for a list; the Symbol Manager of step 4 will. No rebuild is needed for this step.

## What there is now

1. **A plugin can give its whole list.** The app asks `listSymbols` with the kinds it wants, and gets `symbolList` in parts of at most 1,000. Each symbol has the broker's own code and name, exchange, kind, and, where the broker has them, company, lot size, price step and ISIN. Futures and options have their last day and strike; no plugin gives them yet.
2. **A symbol can carry a code.** When the app has linked a symbol to the broker's list, only the code counts, and not the name. So `NSE:BANKNIFTY`, imported from AmiBroker, can get the prices of Definedge's `Nifty Bank` and keep its name in the database.
3. **The contract stays version 1.** A plugin says in `ready` that it gives a list. One that does not say it is never asked, and never gets a code. A plugin of today goes on working, and the plugins of this step work with the app of today.

| Part | Change |
| --- | --- |
| `crates/eod-plugin-sdk/src/broker.rs` | The messages and their checks |
| `crates/eod-broker-kit` | `symbol_list`; it sends the parts and refuses a wrong symbol with a reason |
| `crates/eod-broker-check` | One more point, "Its list of symbols follows the rules", for a plugin that gives one |
| `broker-plugins/definedge` 0.2.0 | Shares and indices of NSE and BSE |
| `broker-plugins/sample-broker` | Its 2,001 made-up symbols |
| `broker-plugins/starter`, `dhamtahub-x` | Say that they give none |

**In the Definedge plugin** an index is now one because of Definedge's list, not because of the app's exchange name. Otherwise a linked `NSE:BANKNIFTY` would have been taken for a share with a volume.

## Checked with Definedge's real list

A copy of the list of 27 December, which DhamTaHub-X keeps on this PC; only read. No login, and Definedge was not asked.

| What | Result |
| --- | --- |
| Symbols given | 9,233: 3,641 NSE and 5,384 BSE shares, 139 NSE and 69 BSE indices, in 10 messages and 0.15 seconds |
| A code or a name twice | None |
| ISIN of shares that the app's database has too | 8,478 the same, one different: `NSE:MITTAL`, as known before |
| Known by name, as before | `NSE` 3,311, `BSE` 5,170, `NSE_INDEX` 48, `BSE_INDEX` 10. No wrong BSE code |

## Checks

- All tests of the messages, the kit, the host, the checking tool and the four plugins: PASS. Clippy with warnings as errors, and Rustfmt: PASS.
- `cargo check` of the application with all its tests: PASS.
- **Not run:** the tests of `src-tauri-shell` (GitHub runs them in the draft [PR #428](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/428)). **Not tested:** the real Definedge.
- The tests of the checking tool take about 90 seconds on this PC, because each starts new copies of an unsigned program.

## Good to know

- **The plugin folder was not built again.** `release/broker-plugins/definedge` is still version 0.1.0, which the owner's live test is written for. Version 0.2.0 is needed from step 4 on, and is built on the owner's word.
- Version 0.2.0 loads the list anew once, because it keeps more of each line.

Backup, in this worktree's `backups`: `pre_opencode_changes_20261228_100427_broker_symbol_list`. **Recovery:** revert the commit.
