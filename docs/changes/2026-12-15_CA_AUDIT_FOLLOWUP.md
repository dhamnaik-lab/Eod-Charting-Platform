# Corporate Actions audit follow-up — 15 December 2026 IST

## BSE Active master

The direct HTTPS probe returned HTTP 403, 427 bytes, `text/html`. It used curl with the Active URL, referer, Accept and user agent from [the transport](../../src-tauri-shell/src/database/bse_identity_imports/master_transport.rs), [source constants](../../crates/eod-plugin-india-ca/src/official_source_urls.rs) and [identity imports](../../src-tauri-shell/src/database/bse_identity_imports.rs). No response was imported. This checks the public endpoint independently of the Rust client.

Direct application success remains unverified. Require a direct transport receipt for the Active CSV with HTTP 200 and successful CSV and population checks. A dated actions JSON response or WebView2 receipt cannot establish that result.

## Supervised first use — pending

The participant supplied the fetch checkpoint. On 15 December, the automated continuation used the installed portable SHA-256 `69D7CA110A48A8AB4BCD3AEA5D05DFC5190B03B8E3C313A59C983DE38A12114A` on the same isolated fixture. The previously recorded participant build had a different hash. The retained receipt showed both exchanges complete for 23–27 November. Validation showed the older grouped event as Ready and the dividend as deferred by policy. The confirmation identified both actions, listed both terms and highlighted the older date. Cancel closed the confirmation. Read-only verification found zero approvals, approval links and revocations. Raw price hashes matched the baseline. The portable was closed. Independent first-time-user comprehension remains unassessed. [Automated continuation](../../tmp/fixtures/CA-Supervised-FirstUse-20261215023017/automated-walkthrough.json)

Use a fresh isolated desktop fixture with a known fetch receipt, an older pending action, a deferred dividend and a reviewable pair. Record the build hash, fixture, receipt and observer date. Keep the expected answers hidden from the participant.

Ask the participant to open Corporate Actions, review the queue and stop at the confirmation dialog. Ask these questions without coaching or opening Maintenance.

1. Which database are you reviewing?
2. Which exchange dates did the last attempt cover? How can you tell whether all requests finished?
3. Why is the older action visible and the dividend absent from Ready?
4. What did Load & Validate change? Which individual actions and terms would confirmation apply?

Cancel the dialog. Stop immediately if the participant thinks validation approved an action. Record each answer verbatim, any assistance and the point of confusion. Pass only if all four answers match the fixture and receipt without help. Verify the approval ledger is unchanged.

## Grouped confirmation — PASS

The original [Track D](../../tmp/fixtures/Phase4-TrackD-AuditGap-20261213/README.md) seeded separate purpose strings for #5001 and #5002. The [grouping model](../../src/plugins/india-ca/corporateActions/workspace/corporateActionClassicModel.ts) requires identical announcement text naming both actions, plus matching exchange, symbol, ISIN, dates, source and source file. Keep the original evidence intact.

The existing Windows portable (SHA-256 `7DC1553AA53E7A8C006E3EA37537563E0DA40B2AAFC7862EE35D346A3A39FCF0`) showed one event and two actions for the exact pair. The review listed #5001 (face value 10 → 5) and #5002 (one bonus share for each share held). Split-only and Bonus-only both displayed the hidden companion warning and made the incomplete pair ineligible for selection. Cancel left the fixture ledger empty and the raw price files matched their original hashes. The live database was untouched. [Results](../../tmp/fixtures/CA-Grouped-Confirmation-20261215013050/results.json) · [All types confirmation](../../tmp/fixtures/CA-Grouped-Confirmation-20261215013050/evidence/All.png)

## Fetch controls

The Actions workspace remembers the selected fetch exchange per local database. Recent sets the India date through 90 days back using the established default. Custom History lets the user set exact dates, and manual date edits switch the control to Custom History. The date range limits source collection.

The Actions workspace suggests gaps using saved official fetch coverage for the selected dates and active database. The India Corporate Actions plugin checks the expected database path and reads the same exchange-specific coverage table used by ordinary Fetch Data on a read-only connection. NSE and BSE suggestions are independent. Selecting a gap pre-fills that exchange and range for the next fetch. Selecting a suggestion leaves the saved exchange preference intact. An unavailable coverage lookup shows a status message. See [backend](../../src-tauri-shell/src/database/corporate_action_imports.rs) and [workspace](../../src/plugins/india-ca/corporateActions/workspace/CorporateActionClassicWorkspace.tsx).

Coverage suggestions passed desktop verification on portable SHA-256 `AB39E4FA14C773CD261B5B76FC844272A8AB7587E3EE2664DD933568F3F4D37A`. For 1–10 October 2026, fixture A suggested 4–5 October for NSE and 1–2 October for BSE. Each single-exchange scope showed only its own gap. Selecting the NSE suggestion filled the exchange and Custom History dates, and switching to fixture B showed full coverage. Returning to fixture A restored its saved exchange preference. Both fixture coverage tables and approval ledgers matched their baselines. The live EOD database was untouched. [Desktop results](../../tmp/fixtures/CA-Coverage-Suggestions-20261215022516/results.json)

Desktop verification passed on the owner-built portable with SHA-256 `B128394D4830B346C8D34BC7F7BCD4D6D009890390351736572CF65B8457F807`. Two isolated fixtures independently retained BSE and NSE when switching databases. The active fixture retained BSE after restarting the portable. Recent restored 16 September through 15 December 2026 IST, Custom History accepted 1–30 June 2026, and manual date editing selected Custom History. Both fixture approval ledgers stayed empty. [Control results](../../tmp/fixtures/CA-Fetch-Controls-20261215020337/controls.json) · [Restart result](../../tmp/fixtures/CA-Fetch-Controls-20261215020337/restart.json)
