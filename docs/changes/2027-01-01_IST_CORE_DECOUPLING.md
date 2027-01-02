# The core without direct links to India code — 1 January 2027 IST

The owner asked on 1 January 2027 for the "remaining de-coupling work". This is Wave 4B-3 of the [decoupling roadmap](../plans/2026-12-20_IST_WAVE4_MULTI_MARKET_DECOUPLING_PLAN.md), with the links that the roadmap did not name. Small pull requests, one on top of the other, made from `main @ 4e78bf3a`.

**State: merged on 2 January 2027, on the owner's word "merge the eight drafts in order once checks are green", each pull request after its checks passed. Built for Windows and tested in the application on the same day before the merge, without #505 and #506, see the [test report](../testing/2027-01-02_IST_CORE_DECOUPLING_APP_TEST.md). After the merge the whole was tested too, with #505 and #506: build `20270102.152605` from `main @ 8688dc35`, on copies, nothing found that the merge broke, see the [second test report](../testing/2027-01-02_IST_MERGED_MAIN_APP_TEST.md).**

| | What | Branch | Merged as |
| --- | --- | --- | --- |
| Step 1 | The BSE code index belongs to the Corporate Actions plugin | `claude/decouple-1-bse-code-index` | [PR #496](https://github.com/dhamnaik-lab/TickAnvil/pull/496), `97e9132c` |
| Step 2 | The core asks the plugin host instead of naming India code | `claude/decouple-2-core-links` | [PR #497](https://github.com/dhamnaik-lab/TickAnvil/pull/497), `5e01e88b` |
| Step 3, part 1 | The writer for a batch of daily bars moves into the core | `claude/decouple-3a-bar-batch-move` | [PR #498](https://github.com/dhamnaik-lab/TickAnvil/pull/498), `31a25aaa` |
| Step 3, part 2 | The core writes the daily bars of any market itself | `claude/decouple-3b-core-daily-writer` | [PR #500](https://github.com/dhamnaik-lab/TickAnvil/pull/500), `b88c1429` |

Nothing that a user sees changes, apart from the points under "To know". No `.eod` file, no journal and no table gets another format.

## Step 1: the BSE code index

| Before | Now |
| --- | --- |
| The core made the unique index `idx_instruments_bse_security_code` in every database, also in one that holds no Indian share | The Corporate Actions plugin makes it, in its own migration |

- The roadmap named the Bhavcopy plugin as the owner. It is the **Corporate Actions plugin**, because only that one writes the code.
- A database that has the index keeps it, under the same name and with the same rule.
- The column `bse_security_code` stays in the core table. To take it out needs a migration of every database.

## Step 2: the links from the core into India code

| The core needed | Before | Now |
| --- | --- | --- |
| Holidays, for the gaps in the quote check | It called the Bhavcopy calendar | A plugin registers its calendar, for a database that has its tables |
| The one-time repairs of the Corporate Actions tables, at each open | They stood in `bootstrap.rs` | They stand with the Corporate Actions code and run from a hook, at the same moment and in the same order |
| The write of an official price adjustment | It stood in `instrument_mutations.rs` | It stands with the Corporate Actions import |
| To take back an approval | The ledger called the Corporate Actions code | The caller hands the ledger the step to run, in the same transaction |
| Dates that were mapped to another symbol, for each price read | It used a type of the Corporate Actions plugin | It uses an interface of the plugin SDK |
| The setting of the official source addresses, which needs a review | The core knew its key | The plugin that owns the key refuses |
| Official watchlists of NSE and BSE | The core named the Bhavcopy plugin | The core asks which plugin answers for the exchange |

New: `plugin_host/database_hooks.rs`. The plugin SDK hands out no database connection, so work that still needs one is registered there, under the id of its plugin. It can go when the code has moved into the crate of the plugin.

New: `core_boundary_tests.rs`. It reads the source and fails when a core file names an India module.

## Step 3: the daily price writer

**Part 1, a pure move.** The code that prepares the recovery journal and writes a batch of daily bars left `bhavcopy/ingestion.rs` for `database/bar_batch_ingestion.rs`, about 1,640 lines. The names lost their "Bhavcopy". The Bhavcopy import decides as before which rows may be written and hands that over as a mask.

**Part 2, the change.** `database/normalized_feed_writer.rs` is the way for a plugin that hands daily bars to the core.

| Before | Now |
| --- | --- |
| The bars of every plugin went through the Bhavcopy code | The plugin that owns an exchange checks its bars. The India plugin does so for NSE, BSE, NSE_INDEX and BSE_INDEX, with the same checks in the same order, also when another plugin sends the bars |
| A batch of another exchange that may only fill missing dates was refused ("Unsafe coverage identity") | A date that the price file or the database holds is kept, a missing one is written |
| After an interruption only the Bhavcopy code could finish a write | With the India plugin it still does, for all sessions. In a build without it, the core finishes its own, and stops at a session of another kind without touching it |

The journal keeps its folder `bhavcopy_recovery`, its schema `eod-bhavcopy-recovery-v1` and its mode `NormalizedFeed`. Two writers at most, as before. Only an append of the newest bars may wait for its sync, under the journal, as before.

## To know

- When the Bhavcopy plugin has failed, an official watchlist says "India Bhavcopy & Exchange Feeds provider unavailable. Watchlists were not synced." It said "India Bhavcopy provider unavailable." before.
- When the Corporate Actions plugin has failed, mapped dates are not used and the check for conflicts still blocks such a price file.
- A build without the India plugins knows no holidays when it opens an Indian database, so the quote check can report a holiday as a gap.
- The daily download does not use the new path of part 2. In the app only the plugin action `ingest_normalized_bars` does, and no window calls it yet. Part 1 does touch the daily download: it runs through the moved code.

## What is still of one market in the core

On purpose: the texts of `browser_collector.rs` (F-13), the names of the recovery journal on disk (F-14), and the rule for a "#" at the end of a BSE symbol in `eod_data.rs`.

Not done, and not in the roadmap:

- **Tables and SQL:** the column `instruments.bse_security_code` and its copy into the external ids (`bootstrap.rs`), `download_log` (`quotes.rs`, `connection_registry.rs`), the ISIN rule for NSE and BSE in the writer (`bar_batch_ingestion.rs`), the ISIN inserts of the identity work (`instrument_mutations.rs`).
- **Rules** of NSE and BSE in the core and in the windows: see [the leftover rules](2027-01-01_IST_MARKET_RULES.md), written after this.
- **Steps 4 and 5** (step 4 has begun on 2 January 2027, see [its record](2027-01-02_IST_BHAVCOPY_OWN_CRATE.md); step 5 too, see [its record](2027-01-02_IST_CORPORATE_ACTIONS_OWN_CRATE.md)): the Bhavcopy code (about 16,000 lines) and the Corporate Actions and identity code (about 68,000 lines) still compile inside the app crate. The core no longer names them, so a move should need few changes in the core. What they still take from the core, such as the database connection, has to come through the plugin SDK first.

## Checks

| Check | Result |
| --- | --- |
| `rustfmt --check` on every changed Rust file | PASS |
| Step 1: the full Rust tests on GitHub at `07c38763` (2,286 passed, 43 ignored as before), and the compile of the build without the India plugins | PASS |
| Step 2: the full Rust tests on GitHub at `e0de4d69` (2,291 passed, 43 ignored as before), and the compile of the build without the India plugins. One test was added after that | PASS |
| Step 3, part 1: the full Rust tests on GitHub at `9c810a3d` (2,291 passed, 43 ignored as before), and the compile of the build without the India plugins. Two imports were corrected and a test was added after that | PASS |
| Step 3, part 2: the full Rust tests on GitHub at `e7979f74` (2,296 passed, 43 ignored as before), the compile of the build without the India plugins, and all renderer tests, the type check and the renderer build | PASS |
| The named Rust tests on Windows, default build, at `d5a5081e` | PASS (1,526 passed, 34 ignored) |
| Tests of a build without the India plugins, on Windows, 2 January 2027: `normalized_feed_writer`, `data_feed_host`, `bootstrap`, `database_hooks` | PASS (24 passed, 1 ignored) |
| Windows build `20270102.123453` from `d5a5081e`, and the application on copies of the databases | PASS for points 1 to 10 of the list below. Every price file is the same as from the app of before, also after an interrupted download. See the [test report](../testing/2027-01-02_IST_CORE_DECOUPLING_APP_TEST.md) |
| Point 11, a batch of another exchange through the plugin action | NOT TESTED in the application. No window calls it; the Rust tests do |

## To look at in the application

On copies of both databases and of the profile.

1. Both databases open, without a message, twice in a row. The number of shares and of saved prices is the one of before.
2. `idx_instruments_bse_security_code` is there once in an Indian database that existed, and in a new one.
3. Quote check of an NSE share over some months: holidays are not reported as gaps.
4. Charts of a share with a split, a bonus and a renamed symbol look as before, adjusted and not.
5. Corporate Actions: approve one action, and take the approval back. The adjusted chart follows.
6. Update an official NSE or BSE watchlist. Change an official source address in the review window.
7. Daily download of one date that is there: nothing changes, and the price files keep their bytes.
8. Daily download of a missing date for NSE, BSE and the indices. Compare the new price files and the table `eod_prices` with a second copy that the app of before has filled for the same date: they are the same.
9. Kill the app during such a download. At the next download it recovers, and the result is the same as in point 8.
10. A repair of an old date that exists.
11. A batch of another exchange through the plugin action, on a new empty database: the tests do this, so it only needs a look if a tool for it is at hand.
