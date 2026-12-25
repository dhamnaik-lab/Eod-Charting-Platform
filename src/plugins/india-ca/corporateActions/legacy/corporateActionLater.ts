import type { CorporateActionImportRow } from '@/platform';
import { hasRightsFinancialTerms, isRightsPriceGapNote } from '../corporateActionValidation';
import { isNseDividendToCheck } from './corporateActionDividendHold';

type LaterRow = Pick<CorporateActionImportRow, 'actionType'> & Partial<Pick<CorporateActionImportRow,
  'exchange' | 'source' | 'purposeRaw' | 'instrumentIsActive' | 'verifiedAdjustmentTarget' | 'reviewStatus' | 'approvedCorporateActionId' | 'parseStatus' | 'factor' | 'priceFactor' | 'cashAmount' | 'ratioNum' | 'ratioDen' | 'rightsSetAside' | 'rightsApproval'>>;

// Digits may be glued to Deb/Debs entitlement terms; Debt/Debit/Debut are words.
const NON_EQUITY_TERMS = /\b(?:DEBENTURES?|DEBS?\d*|NCRPS|CRPS|CCPS|OCPS|PREFERENCE|PREFERRED|PREF|WARRANTS?|CCD|NCD|FCD|ZCCB|BOND|BONDS|DVR|DIFFERENTIAL VOTING)\b/;
const SHARE_DISTRIBUTION = /^FOR DISTRIBUTION OF CHENNAI SUPER KINGS\b.*\bSHARES\b/;

function isInterestDistribution(purpose: string): boolean {
  return /\bINTEREST\b/i.test(purpose) && (/\bPER UNIT\b/i.test(purpose)
    || /\d/.test(purpose));
}

/** Presentation/readiness grouping only: no stored status or financial eligibility change. */
export function isLaterCorporateAction(row: LaterRow): boolean {
  if (row.reviewStatus === 'APPROVED' || row.approvedCorporateActionId != null
    || row.reviewStatus === 'CLOSED_INFORMATIONAL') return false;
  if (row.instrumentIsActive === false && !row.verifiedAdjustmentTarget) return true;
  // B1 is lifted only for NSE dividends that Load & Validate can check.
  if (row.actionType === 'DIVIDEND') return !isNseDividendToCheck(row);
  if (row.rightsSetAside) return true;
  const purpose = (row.purposeRaw ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  if (row.actionType === 'RIGHTS' &&
      (row.parseStatus !== 'PARSED' || !hasRightsFinancialTerms(row) || NON_EQUITY_TERMS.test(purpose))) return true;
  if (row.actionType === 'DEMERGER') return true;
  if (isInterestDistribution(row.purposeRaw ?? '')) return true;
  if (SHARE_DISTRIBUTION.test(purpose)) return true;
  if (/\b(?:CAPITAL REDUCTION|RED(?:UCTION)? OF (?:SHARE |EQUITY )?CAP(?:ITAL)?)\b/.test(purpose)) return true;
  if (/\b(?:INCOME DISTRIBUTION|DISTRIBUTION OF INCOME)\b/.test(purpose)
    || (/\b(?:INVIT|REIT|PER UNIT)\b/.test(purpose) && /\bDISTR(?:I|IT)BUTION\b/.test(purpose))) return true;
  // Security-type admission rules shared with split_bonus_terms::blocker.
  return ['SPLIT', 'BONUS'].includes(row.actionType)
    && NON_EQUITY_TERMS.test(purpose);
}

/** Only the automatic Load & Validate R1 pass defers Later rows. Manual policy APIs are unchanged. */
export function immediateCorporateActionValidationRows<T extends LaterRow>(rows: readonly T[]): T[] {
  return rows.filter(row => !isLaterCorporateAction(row));
}

export const RIGHTS_TERMS_NEEDED = 'Rights: official ratio and issue price still needed. Use Complete this notice in Details';

/** Why a dividend was not checked at all. */
function heldDividendReason(row: LaterRow): string {
  if (row.instrumentIsActive === false && !row.verifiedAdjustmentTarget) return 'Dividend on hold: delisted or inactive company';
  if (row.exchange === 'BSE') return 'Dividend on hold: BSE dividends cannot be approved yet';
  if (row.parseStatus != null && row.parseStatus !== 'PARSED') return 'Dividend on hold: the notice states no clear cash amount';
  if (row.reviewStatus === 'UNRESOLVED' || row.reviewStatus === 'PENDING_ISIN_MISMATCH') return 'Dividend on hold: not matched to a local company';
  return 'Dividend on hold: not checked in this run';
}

/** Use recorded blockers first; fallback descriptions follow explicit row facts. */
export function deferredCorporateActionReason(row: LaterRow & { message?: string | null }, existing = ''): string {
  const purpose = (row.purposeRaw ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  if (SHARE_DISTRIBUTION.test(purpose)) return 'Share distribution (demerger-like): rules not built yet';
  const specific = [row.message, existing].find(text => text && !isRightsPriceGapNote(text) && /^(Awaiting (?:official|verified (?:identity|historical)|identity)|Waiting for (?:EOD|price)|UNSUPPORTED_|INVALID_|AMBIGUOUS_)/i.test(text));
  if (row.actionType === 'DIVIDEND') return heldDividendReason(row) + (specific ? `. Recorded evidence: ${specific}` : '');
  if (specific) return specific;
  if (row.instrumentIsActive === false && !row.verifiedAdjustmentTarget) return 'Delisted or inactive symbol';
  if (isInterestDistribution(row.purposeRaw ?? '') || /\b(?:INCOME DISTRIBUTION|DISTRIBUTION OF INCOME)\b/.test(purpose)
    || (/\bPER UNIT\b/.test(purpose) && /\b(?:INTEREST|DISTRIBUTION|DISTRITBUTION)\b/.test(purpose))) return 'InvIT/REIT distribution: not an equity price adjustment yet';
  if (/\b(?:CAPITAL REDUCTION|RED(?:UCTION)? OF (?:SHARE |EQUITY )?CAP(?:ITAL)?)\b/.test(purpose)) return 'Capital reduction: rules not built yet';
  if (['SPLIT', 'BONUS'].includes(row.actionType) && NON_EQUITY_TERMS.test(purpose)) return 'Non-equity terms (debenture/preference/DVR)';
  // Do not ask for terms that the form would refuse.
  if (row.actionType === 'RIGHTS' && (NON_EQUITY_TERMS.test(purpose) || row.rightsApproval?.status === 'NOT_SUPPORTED')) {
    return 'Rights: this kind of notice cannot be completed here and stays on hold';
  }
  if (row.actionType === 'RIGHTS') return RIGHTS_TERMS_NEEDED;
  if (row.actionType === 'DEMERGER') return 'Demerger: awaiting a verified event-specific adjustment basis';
  return row.message || existing || 'Requires review';
}
