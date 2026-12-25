// CA-07: one plain-language presentation for every Corporate Action row.
// It reuses the CA-01 decision record and, when an exact read supplied them,
// the CA-02 to CA-05 results. It explains and offers a next step; it never
// decides eligibility and never approves.
import type { AdjustedEodCoverage, CorporateActionImportRow } from '@/platform';
import { savedImportDecision } from '../legacy/corporateActionAllTypeReadinessSummary';
import { deferredCorporateActionReason, RIGHTS_TERMS_NEEDED } from '../legacy/corporateActionLater';
import { isOpenRightsNotice } from './rightsCompletion';
import { isNseDividendToCheck, type DividendHold } from '../legacy/corporateActionDividendHold';

export type GuidedAction =
  | 'CHECK_PRICE_COVERAGE'
  | 'VIEW_DISPUTED_DATES'
  | 'VIEW_OFFICIAL_EVIDENCE'
  | 'RETRY_VERIFICATION'
  | 'RETRY_REFRESH'
  | 'OPEN_HISTORY';

export const GUIDED_ACTION_LABELS: Record<GuidedAction, string> = {
  CHECK_PRICE_COVERAGE: 'Check price coverage',
  VIEW_DISPUTED_DATES: 'View disputed dates',
  VIEW_OFFICIAL_EVIDENCE: 'View official evidence',
  RETRY_VERIFICATION: 'Retry verification',
  RETRY_REFRESH: 'Retry refresh',
  OPEN_HISTORY: 'Open history',
};

export type GuidedSituation =
  | 'READY' | 'SAVED_ADJUSTMENT' | 'REFRESH_FAILED' | 'IDENTITY' | 'MIXED_HISTORY' | 'MISSING_QUOTATION'
  | 'RIGHTS_TERMS' | 'RIGHTS_COMPANY' | 'SET_ASIDE' | 'DEMERGER_EVIDENCE' | 'DIVIDEND_POLICY' | 'DIVIDEND_EVIDENCE' | 'INFORMATIONAL' | 'OTHER_HOLD';

export interface GuidedException {
  situation: GuidedSituation;
  /** One plain sentence that names the security and what is needed. */
  title: string;
  affectedDate: string | null;
  /** Where the notice and its evidence came from. */
  source: string;
  /** The exact thing that stops this action, or null when nothing does. */
  blocker: string | null;
  nextStep: string;
  lastCheck: string;
  actions: GuidedAction[];
}

export interface GuidedContext {
  ready?: boolean;
  /** Why the last Load & Validate refused this dividend. */
  dividendHold?: DividendHold | null;
  /** Adjusted-file coverage for this instrument, when it was looked up. */
  coverage?: Pick<AdjustedEodCoverage, 'state' | 'reason'> | null;
}

const name = (row: CorporateActionImportRow) => row.symbol ?? row.bseScripCode ?? row.companyName ?? `Notice ${row.id}`;

const longDate = (date: string | null | undefined): string | null => {
  if (!date) return null;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
};

export function guidedSource(row: CorporateActionImportRow): string {
  const sources = row.evidenceSources.length > 0 ? row.evidenceSources.join(', ') : row.source;
  const captured = row.latestEvidenceCapturedAt ? ` · captured ${row.latestEvidenceCapturedAt}` : '';
  const count = row.evidenceCount > 0 ? ` · ${row.evidenceCount} evidence record${row.evidenceCount === 1 ? '' : 's'}` : ' · no retained evidence';
  return `${row.exchange} · ${sources}${count}${captured}`;
}

export function guidedLastCheck(row: CorporateActionImportRow): string {
  const decision = savedImportDecision(row);
  if (isOpenRightsNotice(row)) {
    if (row.rightsApproval) return 'Terms, prices and company, when this notice was last read';
    return decision?.scanId != null ? 'Price check saved' : 'No saved price check';
  }
  const parts: string[] = [];
  if (decision?.scanId != null) {
    parts.push(`Saved price check #${decision.scanId} (${(decision.scanStatus ?? 'unknown').toLowerCase().replace(/_/g, ' ')})`);
  } else {
    parts.push('No saved price check');
  }
  if (row.eventDateIdentity || row.eventPriceWindow) parts.push('identity and price window read just now');
  return parts.join(' · ');
}

type ObservedCoverage = NonNullable<NonNullable<CorporateActionImportRow['eventPriceWindow']>['observedCoverage']>;

/** Which quotation is missing, with the nearest local bar on each side of the ex-date. */
function missingQuotationTitle(who: string, exDate: string, bars: ObservedCoverage): string {
  const before = longDate(bars.latestBefore);
  const after = longDate(bars.earliestAfter);
  const known = [
    before && `The latest bar before it is ${before}.`,
    after && `The first bar on or after it is ${after}.`,
  ].filter(Boolean).join(' ') || 'No local bar was found.';
  if (bars.needsEarlier && bars.needsLater) return `${who} needs quotations just before and on or after ${exDate}. ${known}`;
  return `${who} needs a quotation ${bars.needsLater ? 'on or after' : 'just before'} ${exDate}. ${known}`;
}

const brokenCoverage = (coverage: GuidedContext['coverage']) =>
  coverage != null && ['PENDING_REFRESH', 'FAILED', 'STALE', 'MISSING', 'BLOCKED'].includes(coverage.state);

/** The presentation for one row. Earlier cases win, so every row has exactly one. */
export function guidedException(row: CorporateActionImportRow, context: GuidedContext = {}): GuidedException {
  const decision = savedImportDecision(row);
  const base = {
    affectedDate: longDate(row.exDate),
    source: guidedSource(row),
    lastCheck: guidedLastCheck(row),
  };
  const who = name(row);

  if (row.approvedCorporateActionId != null) {
    if (brokenCoverage(context.coverage)) {
      return {
        ...base, situation: 'REFRESH_FAILED',
        title: 'This event already has a saved adjustment. The chart refresh failed.',
        blocker: context.coverage?.reason ?? 'The adjusted price file for this security is not current.',
        nextStep: 'Retry the refresh. The saved adjustment is not approved again.',
        actions: ['RETRY_REFRESH', 'OPEN_HISTORY'],
      };
    }
    return {
      ...base, situation: 'SAVED_ADJUSTMENT',
      title: 'This event already has a saved adjustment.',
      blocker: null,
      nextStep: 'Nothing more is needed. Open history to see the saved adjustment.',
      actions: ['OPEN_HISTORY', 'CHECK_PRICE_COVERAGE'],
    };
  }

  if (context.ready) {
    return {
      ...base, situation: 'READY',
      title: `${who} is ready for your review.`,
      blocker: null,
      nextStep: 'Review the terms and the indicative adjustment, then approve if they are right. The app rechecks eligibility when you approve.',
      actions: ['VIEW_OFFICIAL_EVIDENCE'],
    };
  }

  if (row.rightsSetAside) {
    return {
      ...base, situation: 'SET_ASIDE',
      title: `${who} is set aside: no official proof available.`,
      blocker: row.rightsSetAside.reason,
      nextStep: 'Reopen the notice when you find an official document.',
      actions: ['VIEW_OFFICIAL_EVIDENCE'],
    };
  }

  // The backend already judged this rights notice: say what it waits for.
  const judged = row.rightsApproval;
  if (judged) {
    const proposed = row.rightsVerification?.proposal?.issuePrice;
    const company = judged.status === 'COMPANY_UNCONFIRMED' || judged.status === 'UNMATCHED';
    const title = {
      READY: `${who} has complete rights terms.`,
      SET_ASIDE: `${who} is set aside: no official proof available.`,
      UNMATCHED: `${who} is not matched to a local company.`,
      TERMS_NEEDED: proposed != null
        ? `The application proposes a full issue price of Rs ${proposed} for ${who}. It is not saved.`
        : `${who} needs complete rights terms.`,
      NOT_SUPPORTED: `This notice for ${who} cannot be completed here.`,
      INACTIVE_SECURITY: `${who} is delisted or inactive.`,
      PRICES_MISSING: `${who} needs prices on both sides of ${base.affectedDate ?? 'the ex-date'}.`,
      NO_ADJUSTMENT: `The rights terms of ${who} do not change earlier prices.`,
      COMPANY_UNCONFIRMED: `Confirm that this notice belongs to ${who}.`,
    }[judged.status];
    return {
      ...base, situation: company ? 'RIGHTS_COMPANY' : 'RIGHTS_TERMS', title,
      blocker: judged.ready ? null : judged.explanation,
      nextStep: judged.ready ? 'Run Load & Validate, then approve it in Approve Ready.' : judged.nextAction,
      actions: judged.status === 'PRICES_MISSING'
        ? ['CHECK_PRICE_COVERAGE', 'RETRY_VERIFICATION'] : ['VIEW_OFFICIAL_EVIDENCE', 'RETRY_VERIFICATION'],
    };
  }

  // The approval rules decide an NSE dividend. The identity and price-window
  // checks below are stricter and for review only, so they do not explain it.
  if (isNseDividendToCheck(row)) {
    if (row.instrumentIsActive === false && !row.verifiedAdjustmentTarget) {
      return {
        ...base, situation: 'DIVIDEND_POLICY',
        title: `${who} is delisted or inactive.`,
        blocker: 'Dividends of companies that are no longer active stay on hold.',
        nextStep: 'Nothing to do.',
        actions: ['VIEW_OFFICIAL_EVIDENCE'],
      };
    }
    const refused = context.dividendHold;
    return {
      ...base, situation: 'DIVIDEND_EVIDENCE',
      title: refused ? `This dividend of ${who} cannot be approved now.` : `This dividend of ${who} has not been checked yet.`,
      blocker: refused ? refused.label.replace(/^Dividend on hold: (.)/, (_, first: string) => first.toUpperCase()) : null,
      nextStep: refused ? refused.nextStep : 'Run Load & Validate. It checks the company, the NSE record, the amount and the prices.',
      actions: refused?.waiting ? ['CHECK_PRICE_COVERAGE', 'VIEW_OFFICIAL_EVIDENCE'] : ['VIEW_OFFICIAL_EVIDENCE'],
    };
  }

  const window = row.eventPriceWindow;
  if (window && ['CONFLICTING_QUOTATION_EVIDENCE', 'MULTIPLE_POSSIBLE_OWNERS'].includes(window.status)) {
    return {
      ...base, situation: 'MIXED_HISTORY',
      title: `Two price histories appear for ${who}. The dates where they differ need official evidence.`,
      blocker: window.determinationReason,
      nextStep: 'View the disputed dates and supply the official daily quotation files for them.',
      actions: ['VIEW_DISPUTED_DATES', 'RETRY_VERIFICATION'],
    };
  }

  if (window?.status === 'INCORRECT_PRICE_ROUTE') {
    return {
      ...base, situation: 'IDENTITY',
      title: `The price history of ${who} is not proven for every date around ${base.affectedDate ?? 'the event date'}.`,
      blocker: window.determinationReason,
      nextStep: window.nextAction,
      actions: ['VIEW_OFFICIAL_EVIDENCE', 'RETRY_VERIFICATION'],
    };
  }

  // A saved check that found no price data waits for a quotation first. The
  // dates come from the local files, so they are shown even while the identity
  // still needs evidence. A contradicted identity is explained before that.
  const identity = row.eventDateIdentity;
  const exDate = base.affectedDate;
  if (decision?.primaryReason === 'PRICE_WINDOW' && exDate) {
    const bars = window?.observedCoverage;
    if (!window) {
      return {
        ...base, situation: 'MISSING_QUOTATION',
        title: `${who} is waiting for price data around ${exDate}.`,
        blocker: 'The saved price check did not find quotations on both sides of the ex-date.',
        nextStep: 'Retry verification to see which quotation is missing and the nearest available bars.',
        actions: ['RETRY_VERIFICATION', 'CHECK_PRICE_COVERAGE', 'VIEW_OFFICIAL_EVIDENCE'],
      };
    }
    const contradicted = identity != null && !['VERIFIED', 'MISSING_EVIDENCE', 'UNVERIFIED_TRANSITION'].includes(identity.status);
    if (bars && (bars.needsEarlier || bars.needsLater) && !contradicted) {
      return {
        ...base, situation: 'MISSING_QUOTATION',
        title: missingQuotationTitle(who, exDate, bars),
        blocker: identity && identity.status !== 'VERIFIED'
          ? 'The price check needs quotations on both sides of the ex-date. The identity on that date also still needs official evidence.'
          : 'The price check needs quotations on both sides of the ex-date.',
        nextStep: bars.needsLater && !bars.needsEarlier ? 'Update EOD data, then check again.' : 'Check price coverage for the days around the ex-date.',
        actions: ['CHECK_PRICE_COVERAGE', 'RETRY_VERIFICATION', 'VIEW_OFFICIAL_EVIDENCE'],
      };
    }
  }

  if (identity && identity.status !== 'VERIFIED') {
    const twoClasses = identity.status === 'SECURITY_CLASS_MISMATCH' || identity.status === 'SETTLEMENT_SERIES_MISMATCH';
    return {
      ...base, situation: 'IDENTITY',
      title: twoClasses
        ? `Two share classes or settlement series appear for ${who}. The event needs official evidence of which one it belongs to.`
        : `The security behind ${who} on ${base.affectedDate ?? 'the event date'} is not verified.`,
      blocker: identity.determinationReason,
      nextStep: identity.nextAction,
      actions: ['VIEW_OFFICIAL_EVIDENCE', 'RETRY_VERIFICATION'],
    };
  }

  if (window && (window.status === 'MISSING_LATER_QUOTATION' || window.status === 'MISSING_EARLIER_QUOTATION' || window.status === 'SUSPENSION')) {
    const later = window.status !== 'MISSING_EARLIER_QUOTATION';
    const known = later ? window.previous : window.ex;
    return {
      ...base, situation: 'MISSING_QUOTATION',
      title: later
        ? `${who} needs a quotation on or after ${base.affectedDate ?? 'the ex-date'}.${known ? ` The most recent available bar is ${longDate(known.date)}.` : ''}`
        : `${who} needs a quotation before ${base.affectedDate ?? 'the ex-date'}.${known ? ` The earliest available bar is ${longDate(known.date)}.` : ''}`,
      blocker: window.determinationReason,
      nextStep: later ? 'Update EOD data, then check again.' : 'Check price coverage for the days before the ex-date.',
      actions: ['CHECK_PRICE_COVERAGE', 'RETRY_VERIFICATION'],
    };
  }

  const rights = row.rightsVerification;
  if (rights && rights.status !== 'TERMS_VERIFIED') {
    return {
      ...base, situation: 'RIGHTS_TERMS',
      title: rights.proposal?.issuePrice != null
        ? `The application proposes a full issue price of Rs ${rights.proposal.issuePrice} for ${who}. It is not saved.`
        : rights.status === 'PREMIUM_ONLY'
        ? 'The notice gives a premium. The full issue price still needs verification.'
        : `Rights terms for ${who} are incomplete.`,
      blocker: rights.explanation,
      nextStep: rights.nextAction,
      actions: ['VIEW_OFFICIAL_EVIDENCE', 'RETRY_VERIFICATION'],
    };
  }

  const demerger = row.demergerVerification;
  if (demerger && demerger.status !== 'EVIDENCE_COMPLETE') {
    return {
      ...base, situation: 'DEMERGER_EVIDENCE',
      title: `The demerger of ${who} needs official evidence of how cost is split.`,
      blocker: demerger.explanation,
      nextStep: demerger.nextAction,
      actions: ['VIEW_OFFICIAL_EVIDENCE', 'RETRY_VERIFICATION'],
    };
  }

  const dividend = row.dividendEvaluation;
  if (dividend) {
    const policyOnly = dividend.label === 'ORDINARY_CANDIDATE';
    return {
      ...base, situation: policyOnly ? 'DIVIDEND_POLICY' : 'DIVIDEND_EVIDENCE',
      title: policyOnly || dividend.label === 'NEEDS_EVIDENCE'
        ? 'This dividend stays on hold.'
        : dividend.explanation || 'This dividend stays on hold.',
      blocker: policyOnly ? dividend.policyReason : (dividend.checks.find(check => !check.passed)?.detail ?? dividend.explanation),
      nextStep: dividend.nextAction,
      actions: ['VIEW_OFFICIAL_EVIDENCE', 'RETRY_VERIFICATION'],
    };
  }
  if (decision?.primaryReason === 'B1_DEFERRED') {
    return {
      ...base, situation: 'DIVIDEND_POLICY',
      title: 'This dividend stays on hold.',
      blocker: `${deferredCorporateActionReason(row).replace(/^Dividend on hold: (.)/, (_, first: string) => first.toUpperCase())}.`,
      nextStep: 'Nothing to do. Retry verification to see the dividend review.',
      actions: ['RETRY_VERIFICATION', 'VIEW_OFFICIAL_EVIDENCE'],
    };
  }

  if (decision?.outcome === 'INFORMATIONAL') {
    return {
      ...base, situation: 'INFORMATIONAL',
      title: `This notice for ${who} is for information. It does not change prices.`,
      blocker: null,
      nextStep: 'Nothing is needed.',
      actions: ['VIEW_OFFICIAL_EVIDENCE'],
    };
  }

  // A list read does not judge a rights notice yet. Name the button, unless the form refuses this kind of notice.
  if (isOpenRightsNotice(row) && decision?.primaryReason === 'RIGHTS_TERMS'
    && deferredCorporateActionReason(row) === RIGHTS_TERMS_NEEDED) {
    return {
      ...base, situation: 'RIGHTS_TERMS',
      title: `${who} needs complete rights terms.`,
      blocker: 'The official ratio and the full issue price are still needed.',
      nextStep: 'Choose Complete this notice.',
      actions: ['VIEW_OFFICIAL_EVIDENCE', 'RETRY_VERIFICATION'],
    };
  }

  return {
    ...base, situation: 'OTHER_HOLD',
    title: `${who} is waiting for a check.`,
    blocker: decision ? decision.nextAction : (row.message ?? 'This action has not been checked yet.'),
    nextStep: decision ? `Review again when: ${decision.retryTrigger}.` : 'Run Load & Validate, then retry verification.',
    actions: ['RETRY_VERIFICATION', 'VIEW_OFFICIAL_EVIDENCE', 'CHECK_PRICE_COVERAGE'],
  };
}

/** Component and import counts for an event, shown in Details (the main view counts events). */
export function guidedEventCounts(rows: readonly Pick<CorporateActionImportRow, 'id' | 'actionType'>[]): string {
  const components = new Set(rows.map(row => row.actionType)).size;
  return `${components} component${components === 1 ? '' : 's'} · ${rows.length} official notice${rows.length === 1 ? '' : 's'}`;
}
