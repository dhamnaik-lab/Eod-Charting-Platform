# The core without direct links to India code — 1 January 2027 IST

The owner asked on 1 January 2027 for the "remaining de-coupling work". This is Wave 4B-3 of the [decoupling roadmap](../plans/2026-12-20_IST_WAVE4_MULTI_MARKET_DECOUPLING_PLAN.md), with the links that the roadmap did not name. Small pull requests, one on top of the other, made from `main @ 4e78bf3a`.

**State: drafts. Not merged, not built for Windows and not seen in the application. The merge waits for the owner's word.**

| | What | Branch |
| --- | --- | --- |
| Step 1 | The BSE code index belongs to the Corporate Actions plugin | `claude/decouple-1-bse-code-index` |

Nothing that a user sees changes, apart from the points under "To know". No `.eod` file, no journal and no table gets another format.

## Step 1: the BSE code index

| Before | Now |
| --- | --- |
| The core made the unique index `idx_instruments_bse_security_code` in every database, also in one that holds no Indian share | The Corporate Actions plugin makes it, in its own migration |

- The roadmap named the Bhavcopy plugin as the owner. It is the **Corporate Actions plugin**, because only that one writes the code.
- A database that has the index keeps it, under the same name and with the same rule.
- The column `bse_security_code` stays in the core table. To take it out needs a migration of every database.

## To know

- A build without the Corporate Actions plugin does not make the index in a new database. It does not write the code either.

## Checks

| Check | Result |
| --- | --- |
| `rustfmt --check` on every changed Rust file | PASS |
| Step 1: the full Rust tests on GitHub at `07c38763` (2,286 passed, 43 ignored as before), and the compile of the build without the India plugins | PASS |
| Tests of a build without the India plugins | NOT RUN. GitHub compiles that build but does not run its tests |
| A Windows build, and the application on copies of the databases | NOT RUN |

## To look at in the application

On copies of both databases and of the profile.

1. Both databases open, without a message, twice in a row. The number of shares and of saved prices is the one of before.
2. `idx_instruments_bse_security_code` is there once in an Indian database that existed, and in a new one.
