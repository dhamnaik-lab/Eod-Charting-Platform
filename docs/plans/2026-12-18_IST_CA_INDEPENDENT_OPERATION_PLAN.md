# Corporate Actions implementation plan for independent operation

**18 December 2026 IST · EOD Charting Platform · India Corporate Actions**

**Goal.** A first-time user can keep charts and scans current, explain a blocked event and recover from an interruption entirely inside the installed application. The application uses official records, local prices and versioned rules. It requires no AI model, AI account, developer, external script or direct database work for daily operation.

**Status.** The owner agreed with the direction. Planning is complete. Implementation and live acceptance are pending. CA-01 through CA-08 below identify this roadmap. The earlier [adjusted-store and native scanner CA-01 design](2026-12-07_IST_ADJUSTED_EOD_STORE_AND_CA01_DESIGN.md) has a separate history. The [phase tracker](../../NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md) records progress.

## What a user should experience

| User action | Application responsibility | What the user sees |
| --- | --- | --- |
| Open the intended database and run the daily update | Update quotations, identify gaps in official coverage, collect notices and validate changed events | Database, exchanges, dates covered, last success and any missing coverage |
| Review **Ready for approval** | Present one event with its source, affected security, ex-date, terms, components, expected chart impact and any earlier approvals | Exact selection and destination database, with Confirm and Cancel |
| Confirm once | Recheck the same evidence and selection, save eligible adjustments transactionally, refresh affected derived files, charts, indicators and scanner state | Separate results for approval and data refresh, plus a receipt |
| Open **Needs your attention** when shown | Provide dated evidence, conflicting facts, available safe choices and the effect of each choice | A specific decision or an explanation of who must resolve it |
| Return later | Retry waiting cases when evidence changes and reconcile interrupted requests from history | Only new decisions, with previous work available in **Completed** |

Start with the accepted **Fetch Data → Load & Validate → Approve Ready** flow. CA-07 proposes an optional **Update EOD** shortcut for the first two preparation steps after the quotation update. Retain manual exchange and date controls, standalone CA operation, Advanced Maintenance and the existing approval confirmation. A user who only wants quotes can finish that operation independently. No adjustment is authorized by updating, fetching, validating, retrying or reopening.

**Four user views.** Ready for approval requires a deliberate decision. Waiting for data shows what the application needs and its next retry trigger. Needs your attention contains decisions the user can actually make, with a separate list of cases requiring product support. Completed includes approved, already represented and informational outcomes, each labelled distinctly. A deferred policy or unsupported event remains visible in the coverage report with its reason and owner. It cannot silently expire into Completed.

## Baseline and priorities

The 18 December read-only audit at `85c34c5` used the actual `EOD DATABASE` and saved observations. Most recent recorded NSE/BSE fetch coverage ended on 13 December. Recount at CA-01 entry and label every report with its database, date, build, rule version and coverage. These are source-row counts. The UI can group components into one event or recognize an existing adjustment.

| Audit population | Observed | What needs work |
| --- | ---: | --- |
| Imported notices and components | 46,963 | 16,486 approved links, 15,582 closed informational rows and 14,895 open rows |
| Approved ledger | 16,440 | Reconcile multiple import links, event authority, price basis and reproducibility |
| Open dividends | 14,157 | All enter the deferral rule. Only 5,744 have stored status PENDING. Some may already be represented |
| Open rights | 509 | 508 lack at least one positive ratio or price field. The remaining record needs terms and price review |
| Open demergers | 24 | Event-specific adjustment evidence required |
| Open split and bonus rows | 33 | 14 PENDING, of which 13 lack a usable price window and one has conflicting price evidence |
| Open other notices | 172 | Separate unsupported security types, informational notices and potentially material events |

The earlier audit found 11,282 open rows dated before 2026. A December preparation sequence processed 11,318 scan rows, including 10,753 dividends, over roughly 232 seconds. The previous sequence covered the same IDs. Use this as context for measurements, since an ID alone cannot prove its inputs were unchanged.

### Delivery order

| Priority | Phase | Entry dependency | Deliverable |
| --- | --- | --- | --- |
| P0 | CA-01 | Current source and read-only baseline | Reproducible audit and one reason per unresolved component |
| P0 | CA-02 | CA-01 evidence definitions | Dated identity and price ownership with documented exceptions |
| P0 | CA-03 | CA-02 per-instrument results | Resumable adjusted sync with truthful coverage |
| P1 | CA-04 | CA-01 and CA-02, owner decision on dividend eligibility | Verified dividend review by exchange |
| P1 | CA-05 | CA-01 and CA-02, agreed authority for each event type | Rights and demerger evidence and review |
| P1 | CA-06 | Stable outcomes from CA-02 through CA-05 | Incremental checks with full recheck available |
| P2 | CA-07 | Stable decision and recovery rules | Simplified daily workflow and in-app explanations |
| Release | CA-08 | All earlier acceptance evidence | Independent operation on the normal Windows desktop |

Deliver CA-01 to CA-03 first. CA-04 and CA-05 can progress independently once their evidence and policy requirements are settled. Show the CA-01 reason and evidence in the existing Details view early. Use CA-07 for the full workflow change. Review each phase in small, independently reversible changes.

## CA-01 · Establish historical accuracy and explain every hold

**01A — Read-only inventory.** Extend the [reconciliation preflight](../../src-tauri-shell/src/database/corporate_action_imports/reconciliation_preflight.rs). Count source rows, distinct events, event components, approved links, ledger actions and revocations separately. Reconcile the counts and flag missing links, contradictory terms, repeated economic events, legitimate combined actions and cross-exchange differences. Read saved evidence without triggering Fetch, Load & Validate, closure, reclassification or approval.

**01B — Reproduce prior adjustments.** Start with the 220 approved demerger imports linked to 217 adjustments carrying price-implied evidence. Compare VERANDA across exchanges on 6 October 2026. Then cover dividends, splits and bonuses. Verify same-date cash components, the JOJO duplicate linked twice to one action, real split-plus-bonus pairs and exceptional approvals. Preserve both the original decision and the current assessment. Classify each ledger entry as reproducible, missing evidence, conflicting or outside current policy. A difference opens a review case. Any correction requires a separate reviewed decision with the old and proposed effects visible.

**01C — One decision record.** Use the backend to produce a stable event key, source and component IDs, database identifier, existing ledger links, policy version, evidence references, outcome, primary reason, secondary blockers, responsible party, next action, retry trigger and adjustment impact. Distinguish observed price availability from verified financial eligibility. Feed the same decision to the table, totals, Details and approval preview. The backend still rechecks writes. Preserve unknown historical actors as unknown. Record the approval route and user confirmation receipt for future decisions.

**Exit.** Every source row reconciles to one outcome for its scope. Every ledger record has an assessment. Every hold has a reason and owner. The audit can be repeated with identical input and produces identical decisions. Produce a ranked exception report and a list of unresolved historical effects. Keep original prices, evidence, statuses and ledger intact during this audit.

## CA-02 · Resolve identity at the event date

**02A — Collect proof.** Reuse the [BSE master importer](../../src-tauri-shell/src/database/corporate_action_imports/bse_identity_mapping.rs), [symbol resolver](../../crates/eod-plugin-india-ca/src/symbol_resolution.rs) and [historical price reader](../../src-tauri-shell/src/database/eod_data.rs). Resolve exchange, official code, security class, full ISIN, settlement series, symbol and effective interval. Retain source bytes or an immutable reference, digest, date and row locator. Require a dated official link for renames, changed ISINs or multiple potential owners. Keep ordinary and T+0 price histories separate. A shared ISIN or similar name only identifies candidates.

**02B — Resolve price windows.** For the 11 BSE rows using nine legacy numeric codes, compare the event-date master, official change history, daily quotation identity and local files. For example, inspect 507912 with LKPFIN and GYFTR around 6 March 2026. Distinguish wrong price route, missing earlier bar, missing later bar, suspension, conflicting prices and unverified identity. Treat DHARTI as a price discrepancy, AVENIQUE and ANTARIKSH as different missing-window cases, and NIRMA as mixed terms. Never force a match from price movement.

**02C — Mixed files.** Use 505196/TIL as the first regression. Ordinary TIL maps to 505196 / INE806C01018. Partly paid TILPP maps to 890237 / IN9806C01016. Check the 18 conflicting dates from 16 April through 15 May 2026 individually against official BSE quotations, including instrument identity, OHLC and volume. Verify the other overlaps separately. The listing window alone cannot assign a bar. Offer a reviewed, reversible read-time mapping only for proven dates. Preserve the source files and original metadata as evidence. Quarantine disputed dates and disclose incomplete history until resolved.

**Exit.** Each of the nine codes has either verified dated routing or an explicit evidence gap. No date is counted twice. Mixed ownership, rename boundaries, conflicting ISINs, ordinary versus partly paid shares and T+0 remain distinguishable in charts, CA verification and scans. Reopening reproduces the same result. Record all raw-file SHA-256 differences, with zero changes attributable to CA.

## CA-03 · Make adjusted synchronization resilient

**03A — Account for every instrument.** Change the [adjusted store](../../src-tauri-shell/src/database/adjusted_eod.rs) to report isolated identity and price failures per instrument during both status collection and sync. Track fresh, newly written, skipped empty, blocked, stale, missing and failed outcomes with an explicit denominator. Stop the operation for database mismatch, unsafe storage paths, failed shared schema reads or lost writer ownership. Preserve the previous good generation on failure. Suppress orphan removal if any ownership or inventory is uncertain.

**03B — Publish and resume.** Retain the database writer lock, atomic file replacement and freshness checks. Include the verified routing version in dependencies. Mark interrupted or mismatched outputs stale and resume idempotently. After successful approval, refresh only affected histories. If refresh fails, offer **Retry refresh** and preserve the approval receipt. Rebuild from the ledger and raw data when required.

**03C — Protect consumers.** Show incomplete coverage in charts and scans. Allow the existing adjusted calculation fallback only with trustworthy source history. Never silently substitute raw prices or stale output. A scan must disclose exclusions and require an explicit reduced scope or stop if completeness is required. Keep the canonical adjusted file basis as split, bonus, demerger and rights. Dividend-enabled charts use the separate calculation path.

**Exit.** With one blocked TIL case, eligible instruments synchronize and TIL is accurately reported. After a verified resolution, retry updates the affected instruments. A second unchanged sync writes zero files. Reconcile counts against files, headers, bar counts, ledger state and sampled chart/scan values. Test interrupted writes, low disk space and restart. Compare all raw hashes immediately before and after CA-only sync, with quotation downloads paused.

## CA-04 · Restore useful dividend verification

**04A — Explain existing policy first.** The 13 December B1 decision defers pending dividends. The [classifier](../../src/plugins/india-ca/corporateActions/legacy/corporateActionLater.ts) excludes them from automatic eligibility checks and the [backend dividend rules](../../src-tauri-shell/src/database/corporate_action_imports/auto_approval.rs) limit the current simple-cash policy to NSE. Show the last check, whether its inputs are current, and the policy reason. Prioritize already represented dividends before assigning a hold. Use read-only evaluation to quantify candidates before changing eligibility.

**04B — Review one class at a time.** Obtain a policy decision for simple NSE cash dividends first. Then add an independently verified BSE evidence route. Require exact identity, official terms, positive per-share cash, valid dates, fresh price basis, source provenance and duplicate checks. Validate percentage dividends against the face value effective on that date. Separate special, combined, inclusive, per-unit and non-equity distributions. Reject ambiguous totals. Include tests for multiple legitimate same-day payments and repeated notices.

**04C — Explicit approval.** Reuse the prepared-scope evidence and backend confirmation checks. A changed price, identity, policy, source, database or selected component invalidates the displayed approval. Keep automatic write stages disabled. Show the effect of enabling dividends on charts separately from the stored adjusted-file basis.

**Exit.** Each exchange has a documented eligibility matrix. Ordinary, unsupported, previously represented and conflicting cases have consistent labels across views. No approval occurs during evaluation, cancellation, restart or retry. Verify totals against a fresh snapshot and explain changes from the 4,746 older ineligible checks.

## CA-05 · Verify rights and demerger terms

**05A — Rights.** Extend [term parsing](../../crates/eod-plugin-india-ca/src/corporate_action_parsing.rs) and [factor calculation](../../src-tauri-shell/src/database/instrument_mutations.rs). Capture the offer document, ratio direction, full issue price, premium, face value, payment schedule and dated cum-price. Distinguish ordinary shares, rights entitlements and partly paid instruments. Check CENTRLROAD #32772, whose wording refers to a premium. A positive parsed number alone cannot establish the total subscription price. Show the source terms and theoretical ex-rights calculation before approval.

**05B — Demergers.** Agree on acceptable event-specific evidence, calculation method, effective date, security class and treatment of multiple resulting entities. Preserve historical factors until reviewed. Present the old value, proposed value, source and expected impact. Keep cases with only an observed price gap or entitlement ratio on hold. Use a separate policy for capital reductions, consolidations, amalgamations and unit distributions.

**05C — Evidence recovery.** Prefer supported official structured feeds. For inaccessible or changed formats, keep the last verified receipt, show the failed exchange and date, and offer a controlled import of an official file with a source preview. Unsupported formats require a maintained parser or a documented review route. Re-evaluate only the affected events.

**Exit.** A reader can reproduce each proposed factor from its evidence. Premium-only notices, incomplete payment schedules, unsupported instruments and conflicting allocations cannot reach approval. No historical factor is rewritten implicitly. Record unresolved cases independently of supported cases.

## CA-06 · Check only what changed

**06A — Dependencies.** Extend existing coverage receipts and validation checkpoints. Key a result by database, exchange, event, component set, source revision, parsed terms, dated identity, policy, price window and related ledger entries. Include newly available quotes, renames, revocations, revised notices, same-day companions and changes to the effective date. Missing or untrusted dependencies force re-evaluation. Continue to recheck approval in the backend regardless of cached status.

**06B — Bounded work.** Change [pending preparation](../../src/plugins/india-ca/corporateActions/legacy/corporateActionImportOperations.ts) to reuse current results, retry source gaps on the next relevant update, and show progress and cancellation. Keep validation for policy-deferred cases available on demand. Coalesce identical work and stop publishing results when the database changes. A source failure leaves a visible coverage gap. Keep a manual full recheck for recovery and comparison.

**Exit.** Compare incremental and full results on identical data, including the reasons and component IDs. Require identical decisions, zero repeated expensive scans of unchanged eligible input sets, and zero lost invalidations. Exercise one new quote, a late source revision, a renamed symbol, a paired event, a policy change and a revoked action. Record cold and warm elapsed time, rows reused, rows recomputed and errors on the same build and hardware. Report the measured improvement.

## CA-07 · Simplify daily operation

**07A — One consistent presentation.** Move decision presentation out of the [host dialog](../../src/plugins/india-ca/components/CorporateActionHostDialog.tsx) in small changes. Reuse the [workspace event grouping](../../src/plugins/india-ca/corporateActions/workspace/corporateActionClassicModel.ts) and the CA-01 result in both the main view and type summary. Keep stored status, verification status and approval outcome distinct. Count events in the main view and show component and import counts in Details. Preserve keyboard access, search, date controls, filters and maintenance tools.

**07B — Guided exceptions.** Give each row a plain-language title, affected date, supporting source, exact blocker, next step and last check. Example messages follow.

| Situation | Message | Available action |
| --- | --- | --- |
| Missing ex-date bar | AVENIQUE needs a quotation on or after 11 December. The most recent available bar is 10 December. | Check price coverage |
| Identity conflict | Two share classes appear in the same history. Eighteen dates need official evidence. | View disputed dates |
| Missing rights terms | The notice gives a premium. The full issue price still needs verification. | View official terms |
| Existing approval | This event already has a saved adjustment. The chart refresh failed. | Retry refresh |
| Policy hold | Dividend approval is deferred under the current policy. | View policy and last check |

**07C — Daily update and recovery.** After an explicit workflow decision, offer the combined preparation shortcut. Report quotation, official-source, validation and adjusted-file results independently. Clearly distinguish the fetch range from the full outstanding queue. Display older and other-exchange events before confirmation. Never add hidden components to a selection. For a lost response, reconcile the exact IDs against the original database before offering any further approval.

**Exit.** With no eligible events, an update ends with a clear summary and no confirmation prompt. With eligible events, review requires one deliberate confirmation per reviewed selection. Cancel writes zero financial records. Filters, reopening, lost acknowledgements and database changes preserve the intended scope. The normal path requires no Advanced Maintenance navigation.

## CA-08 · Prove independent operation

**08A — Engineering checks.** Run the smallest affected Rust and renderer checks for each slice. Cover older databases, unsupported source formats, stale approvals, concurrent updates, restart and missing plugins. Verify the standalone Core still works independently of India plugins. Use the shared Cargo wrapper, serial validation and the repository Rustfmt gate. Retain regression evidence under `tmp/fixtures/`. Keep release and portable rebuilding with the owner under BUILD-01.

**08B — Native Windows acceptance.** Use the owner-built portable on the normal Windows desktop with the actual intended EOD database. Record the executable hash, build, database path, active policy and coverage. Separate quotation ingestion from CA-only integrity measurements. Compare all raw paths, lengths and SHA-256 hashes across the CA-only window. Scope live financial actions, identity corrections and historical remediation separately. Use isolated regression evidence for destructive failure scenarios and record the distinction in the report.

**08C — First-time user walkthrough.** Observe a user complete a normal update, locate any missing coverage, distinguish a waiting event from a decision, inspect a grouped approval, cancel, recover a saved outcome and explain the impact of a blocked instrument on a scan. Include a day with no changes, an unavailable exchange and a file containing prices from two share classes. Use the installed help and the application alone. Record any outside assistance, wrong interpretations, elapsed time and clicks. Any required developer, SQL, script or AI assistance fails that scenario.

**Release criteria**

| Measure | Required outcome |
| --- | --- |
| Reconciliation | Every import and ledger entry accounted for. Zero unexplained holds |
| Trust | Every new adjustment reproducible from saved evidence and a confirmed scope. Historical uncertainty visible |
| Safety | Zero unintended approvals, duplicate financial effects, wrong-database writes or CA-caused raw-file changes |
| Coverage | Every expected instrument accounted for. Partial results remain visible everywhere they affect analysis |
| Independence | All supported daily and recovery scenarios completed unaided. No model, model service, AI credential or external developer tool required |
| Connectivity | Local history, receipts and explanations remain available offline. Missing official coverage is visible until online collection succeeds |

Record a pass, failure or unverified result for each scenario. A blocked security can coexist with a successful recovery test. Full-market adjusted coverage requires all intended instruments to be current or explicitly accounted for under the selected scope.

## Delivery controls and decisions

Keep India rules and evidence collection in the India plugins. Core owns database targeting, locks, ledger transactions, canonical files and approval grants. Use [the existing bridge](../../src/platform/tauriDesktop.ts) for renderer calls. Prefer additive, backward-compatible evidence metadata. An older adjustment with incomplete proof stays visible with its original history. A newly recognized source format needs deterministic parsing, regression examples and a version change.

| Decision point | Proposed default | Required before changing behavior |
| --- | --- | --- |
| Historical findings | Report discrepancies and preserve prior effects | Owner-reviewed correction scope, expected impact, backup and recovery procedure |
| BSE ownership | Preserve separate settlement histories and existing A1 policy | Reviewed dated evidence and a decision on any entitlement change |
| Dividend eligibility | Keep B1 deferral during measurement | Review NSE and BSE policies independently before enabling eligibility |
| Partial adjusted coverage | Disclose every exclusion and stop a complete-universe scan on gaps | Agree on reduced-scope behavior and visible coverage wording |
| Simplified update | Retain three independent actions while developing the shortcut | Confirm collection scope, retry behavior and approval preview |

For each phase, capture baseline, affected files, backup, focused checks, outstanding risks and a recovery path. Roll back a feature by returning to the last verified workflow compatible with its data. Preserve receipts and approval history. Use the reviewed revocation or correction flow for committed financial actions. Keep interrupted sync work resumable. Update the [handoff](../../HANDOFF.md) and phase tracker with actual results.

**First implementation slice — CA-01A.** Extend the existing read-only preflight and expose a reconciliation report. Start with approved demergers, then cover the entire ledger and open queue. Deliver counts, evidence gaps, examples, stable reason codes and the smallest relevant regression checks. Review the results before starting any corrective work.
