# Remaining work and model plan (4 December 2026, IST)

Owner request: plan the remaining work so it costs fewer Kiro Crew credits, and say which model to use for each step. Waves 1 to 7 are merged (`main` `6dbc78f`, PR #173). Item details stay in [the waves plan](2026-12-03_IST_AUDIT_FIX_WAVES_PLAN.md); this file adds the order, the run size and the model for each step.

## Model switch rule (for every agent)

1. Before a step starts, find its row below and read the **Model** and **Effort** columns.
2. Compare them with the current model (shown in the session context and at the bottom of the chat).
3. If they differ, **stop before any work** and ask the owner to switch, in one line: "Please switch to `<model>` with effort `<effort>` (model picker at the bottom of the chat), then send 'go'." Wait for the reply.
4. Escalate to `claude-opus-5.5` High when a check fails twice on Sonnet, when the work turns out to touch a risk area below, or when the owner asks.
5. Go back to `claude-sonnet-5.5` for rebuild scripts, CI reading, merges and docs once the risky step is done.
6. Start a new chat for each run (see "Runs"). A long chat makes every reply cost more.

## Models available (multipliers from the model picker, 4 December 2026)

| Model | Cost | Use it for |
|---|---|---|
| `claude-sonnet-5.5` | 1.3x | Default. Read-only maps, small fixes with a clear audit fix, renderer labels, tests, docs, rebuild blocks, CI, merges, desktop checks |
| `claude-opus-5.5` | 2.0x | Design and plans; code in the risk areas; a problem that failed twice |
| `claude-sonnet-5` | 1.3x | Not needed; same cost as Sonnet 5.5 |
| `claude-opus-5` | 2.2x | Not used; costs more than Opus 5.5 |
| `grok-4.7` | 2.7x | Not used; preview and most expensive |
| `amazon-ergo` | 1.2x | Not used for this repo; experimental preview |

Effort: **Low** for docs, status and merges; **Medium** for rebuild/CI/desktop checks and small renderer edits; **High** for code, maps and plans.

Risk areas (always `claude-opus-5.5` High for design and code): raw `.eod` price files and their write paths, price-store locks, Corporate Action approval and adjustment writes, database open/close/switch, Bhavcopy recovery journal and checkpoints.

The cost figures are the picker's multipliers. Kiro has not measured credit use per step.

## Runs (one new chat each)

### Run 1: Wave 8 clean-up, limits and labels

Prompt file: [Wave 8 prompt](2026-12-04_IST_WAVE8_CLEANUP_LIMITS_LABELS_PROMPT.md).

| Step | Work | Model | Effort |
|---|---|---|---|
| 1 | Read-only map of all 13 items; report; owner yes | `claude-sonnet-5.5` | High |
| 2 | 8a backend data safety: H-01 lock poison, A-06 failed price-file write reported, A-16 storage-mode read error, L-02 data-path errors to the runtime log | `claude-opus-5.5` | High |
| 3 | 8b download and link safety plus labels: C-05 body size and redirect limits, C-06 official https URL overrides, F-02 https-only external links, C-03 activity report Failed, D-04 "Raw prices" label, C-10 held-series message | `claude-sonnet-5.5` | High |
| 4 | 8c docs: K-01 phase tracker, K-03 architecture doc, K-04 file inventory | `claude-sonnet-5.5` | Low |
| 5 | Publish PRs, read CI, one owner rebuild for 8a+8b, desktop checks, merge on yes, HANDOFF | `claude-sonnet-5.5` | Medium |

### Run 2: Follow-up investigations (read-only first)

| Step | Work | Model | Effort |
|---|---|---|---|
| 1 | Missing holidays 2026-09-14, 10-02, 10-20, 11-10, 11-24: check official calendars; propose a holiday-calendar update | `claude-sonnet-5.5` | Medium |
| 2 | NSE corporate-action fetch HTTP 403; BSE "Invalid HTTP header" on 16 and 18 Nov; repair re-download "68 existing, 0 imported" | `claude-sonnet-5.5` | High |
| 3 | Count the 409 pending Rights that the 7-day previous-close limit blocks (read-only) | `claude-sonnet-5.5` | Medium |
| 4 | Closing the Download Bhavcopy window does not stop the download (small fix) | `claude-sonnet-5.5` | High |
| 5 | Flaky `CANONICAL_PRICE_STORE_BUSY` quote tests | `claude-opus-5.5` | High |
| 6 | Portable build rewrites `Cargo.toml` with LF; `zip` 0.6.6 advisories | `claude-sonnet-5.5` | Medium |
| 7 | Wave 7 gaps: test the scanner settings re-read (E-06); see the "Saved layout" warning toast; show a view with high over 21x low on Log | `claude-sonnet-5.5` | Medium |

### Run 3: Repair of 89 legacy NSE `.eod` files with duplicate dates (`EOD DATABASE`)

| Step | Work | Model | Effort |
|---|---|---|---|
| 1 | Read-only plan: which files, which duplicates, which row to keep, backup and rollback | `claude-opus-5.5` | High |
| 2 | Owner approval of the plan (names every write) | owner | |
| 3 | Repair code and tests | `claude-opus-5.5` | High |
| 4 | Rebuild, run on a copy, then on `EOD DATABASE` after a yes; counts before and after | `claude-sonnet-5.5` | Medium |

### Run 4 and later: "Later" items (plan first, then code)

| Item | Plan | Code |
|---|---|---|
| H-02 synchronous commands off the main thread | `claude-opus-5.5` High | `claude-opus-5.5` High |
| B-07 revoke an approved corporate action | `claude-opus-5.5` High | `claude-opus-5.5` High |
| D-04 adjusted scanning | `claude-opus-5.5` High | `claude-opus-5.5` High |
| E-05 JavaScript and alert scans bound to one database | `claude-opus-5.5` High | `claude-sonnet-5.5` High |
| D-01 renderer cache limit | `claude-sonnet-5.5` High | `claude-sonnet-5.5` High |
| E-08 reload only visible tabs after a database change | `claude-sonnet-5.5` High | `claude-sonnet-5.5` High |
| C-07 long date ranges in windows | `claude-sonnet-5.5` High | `claude-sonnet-5.5` High |
| C-04 special trading sessions source | `claude-sonnet-5.5` High | `claude-sonnet-5.5` High |
| L-01 split very large modules | `claude-opus-5.5` High | `claude-sonnet-5.5` High |
| L-03 remove retired code; clippy findings | `claude-sonnet-5.5` Medium | `claude-sonnet-5.5` Medium |
| Unmaintained or unsound crates from the advisory report | `claude-sonnet-5.5` High | `claude-sonnet-5.5` High |

### Non-audit work (from the phase tracker)

Multi-chart layout, PERF-01 more tests, WP-05 alert review, RENDER, DEP-02D/E, IEOD, BSE Phase 2c, DIST-01, native scanner retirement, Corporate Actions window redesign. For each: read its section in `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md` with `claude-sonnet-5.5` Medium; write the plan with `claude-opus-5.5` High; build with `claude-sonnet-5.5` High unless it falls in a risk area.

## Ways to save credits that keep safety

- One new chat per run, started from the run's prompt file; do not reload old history.
- Batch small items into one run with one rebuild, as in Run 1.
- Use Sonnet for read-only maps, CI reading, rebuild blocks and merges.
- Keep the owner rebuild and Kiro's desktop checks; they catch what tests miss.
