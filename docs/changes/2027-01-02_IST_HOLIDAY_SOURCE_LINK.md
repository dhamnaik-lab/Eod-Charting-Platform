# The link of a holiday calendar can be saved — 2 January 2027 IST

Found while the Bhavcopy code is made ready for its own crate (step 4 of the [core without direct links to India code](2027-01-01_IST_CORE_DECOUPLING.md)), and older than that work. Branch `claude/holiday-source-save`, from `main @ 005dcdf1`.

**State: draft. Not merged, not built for Windows and not seen in the application. The merge waits for the owner's word.**

## The fault

| | |
| --- | --- |
| What a user saw | In the Market Holiday tab, saving the source link of an exchange and year always ended in an error: "ON CONFLICT clause does not match any PRIMARY KEY or UNIQUE constraint" |
| What follows from it | The app holds links for 2026 only, and a new year is meant to be added there. So "Sync Official Holidays" had no source for 2027. The import of a CSV file worked and still does |
| Since when | 11 November 2026 (`79803371`) |
| Why | The table `holiday_source_registry` has the key exchange, year and document number. The command named only exchange and year, and SQLite refuses such a statement before it writes anything |

## What changed

`bhavcopy/holiday_sync.rs`: the command names the whole key, with document number 0, the first document of a year. Its work on the database stands in a function of its own, `upsert_holiday_source_url_to_connection`, so that a test can call it.

## What stays as it was

- The rules for a link: https only, and only the sites of NSE and BSE. The app picks the reader of the page from the exchange.
- A second document of a year, such as the amendment of BSE for 2026, is not touched by a save.
- No table changes, and no row is added by itself. The links for 2027 are the user's to save.

## Checks

| Check | Result |
| --- | --- |
| The old statement against the same table, in SQLite by itself | FAILED as expected, with the message above |
| `rustfmt --check` on the changed Rust file | PASS |
| New test `a_saved_source_link_adds_a_year_and_a_second_save_replaces_it`, and the full Rust tests | GitHub runs them for the pull request |
| A Windows build, and the application | NOT RUN |

## To look at in the application

On a copy of a database: open Market Holidays, choose 2027, save the NSE link that 2026 has, and press Sync Official Holidays. The preview shows the NSE holidays of 2027 if NSE has published them. Save the link again: no error, and still one link for NSE.
