import type { CorporateActionDividendPreparedScopeEvaluationDisposition, CorporateActionImportRow } from '@/platform';

type DividendRow = Partial<Pick<CorporateActionImportRow, 'actionType' | 'exchange' | 'source' | 'parseStatus' | 'reviewStatus'>>;

/**
 * NSE dividends that Load & Validate checks against the approval rules. Every
 * other pending dividend stays on hold (B1). The backend decision uses the same
 * four facts, and only the backend rules can make one Ready.
 */
export function isNseDividendToCheck(row: DividendRow): boolean {
  return row.actionType === 'DIVIDEND' && row.exchange === 'NSE' && row.source === 'NSE_API'
    && row.parseStatus === 'PARSED' && row.reviewStatus === 'PENDING';
}

export interface DividendHold {
  /** What stops this dividend, in plain words. */
  label: string;
  nextStep: string;
  /** New price data or the ex-date itself can change the answer. */
  waiting: boolean;
}

const hold = (label: string, nextStep: string, waiting = false): DividendHold => ({ label, nextStep, waiting });

/** Plain words for a refusal of the dividend approval rules. The backend reason stays in Details. */
export function dividendHold(reason: string): DividendHold {
  if (/before the official ex-date|^Scheduled/i.test(reason)) {
    return hold('Waiting for the ex-date', 'Run Load & Validate after the ex-date.', true);
  }
  if (/must be smaller than/i.test(reason)) {
    return hold('Dividend on hold: the amount is not below the previous close', 'Compare the amount in the notice with the prices.');
  }
  if (/^Waiting for EOD|previous.close|previous trade date|EOD close/i.test(reason)) {
    return hold('Waiting for EOD data', 'Update EOD data for the days around the ex-date, then run Load & Validate.', true);
  }
  if (/ordinary equity/i.test(reason)) {
    return hold('Dividend on hold: not an ordinary equity share', 'Nothing to do. Such shares are left out.');
  }
  if (/already exists/i.test(reason)) {
    return hold('Dividend on hold: a saved adjustment already exists on this date', 'Compare it with the saved adjustment in Approved history.');
  }
  if (/same-date/i.test(reason)) {
    return hold('Dividend on hold: another notice on the same date', 'Compare the notices of that date.');
  }
  if (/witness|official.source/i.test(reason)) {
    return hold('Dividend on hold: the saved NSE records are missing or differ', 'Fetch this date from NSE again, then compare the records.');
  }
  if (/identity|ISIN/i.test(reason)) {
    return hold('Dividend on hold: the company on the ex-date is not proven', 'Check the symbol and ISIN history in Identity & History.');
  }
  if (/cash/i.test(reason)) {
    return hold('Dividend on hold: the cash amount or wording is not clear', 'Compare the notice with the saved amount.');
  }
  return hold('Dividend on hold: needs verification', 'Read the reason in Details.');
}

/** Checked and refused for a reason that new prices cannot change: listed as Deferred, not as open work. */
export function heldDividendIds(
  dispositions: Iterable<Pick<CorporateActionDividendPreparedScopeEvaluationDisposition, 'importId' | 'disposition' | 'reason'>>,
): Set<number> {
  const held = new Set<number>();
  for (const item of dispositions) {
    if (item.disposition === 'INELIGIBLE' && !dividendHold(item.reason).waiting) held.add(item.importId);
  }
  return held;
}
