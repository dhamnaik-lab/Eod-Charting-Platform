import { describe, expect, it } from 'vitest';
import { dividendHold, heldDividendIds, isNseDividendToCheck } from '../legacy/corporateActionDividendHold';

// The left texts are the refusals of the backend approval rules (auto_approval.rs).
const refusals: Array<[string, string, boolean]> = [
  ['No current machine-proven identity satisfies Dividend R1.', 'Dividend on hold: the company on the ex-date is not proven', false],
  ['Awaiting verified dated price-route identity: missing or conflicting full-ISIN evidence along rename chain', 'Dividend on hold: the company on the ex-date is not proven', false],
  ['The saved rename history names ACRYSIL as the current symbol of CARYSIL, so the identity is not settled for Dividend R1.', 'Dividend on hold: the company on the ex-date is not proven', false],
  ['Dividend R1 requires exactly one exact persisted NSE_API official-source witness.', 'Dividend on hold: the saved NSE records are missing or differ', false],
  ['Dividend R1 cash evidence: Unrecognized or qualified single-cash per-share wording.', 'Dividend on hold: the cash amount or wording is not clear', false],
  ['Same-date automatic-exclusion DIVIDEND peer is excluded from Dividend R1.', 'Dividend on hold: another notice on the same date', false],
  ['Dividend R1 requires manual reconciliation when a matching canonical Corporate Action already exists.', 'Dividend on hold: a saved adjustment already exists on this date', false],
  ['Dividend R1 covers ordinary equity shares only; this ISIN belongs to another kind of security.', 'Dividend on hold: not an ordinary equity share', false],
  ['Dividend R1 requires a usable local previous-close basis: Dividend amount must be smaller than the local previous close.', 'Dividend on hold: the amount is not below the previous close', false],
  ['Dividend R1 requires a usable local previous-close basis: PREVIOUS_CLOSE_TOO_OLD: the previous trade date must be within 7 days', 'Waiting for EOD data', true],
  ['Dividend R1 requires the previous trade date within 7 calendar days before the ex-date; found 9 day(s).', 'Waiting for EOD data', true],
  ['Dividend R1 requires a valid local ex-date or next-trading-date EOD close within seven calendar days.', 'Waiting for EOD data', true],
  ['Waiting for EOD Data: cum-date and ex-date trading bars are not both available.', 'Waiting for EOD data', true],
  ['Dividend R1 cannot approve before the official ex-date.', 'Waiting for the ex-date', true],
  ['Something new', 'Dividend on hold: needs verification', false],
];

describe('reasons for a refused NSE dividend', () => {
  it.each(refusals)('%s', (reason, label, waiting) => {
    const hold = dividendHold(reason);
    expect(hold.label).toBe(label);
    expect(hold.waiting).toBe(waiting);
    expect(hold.nextStep.length).toBeGreaterThan(0);
  });

  it('holds only refused dividends that new prices cannot change', () => {
    const held = heldDividendIds(refusals.map(([reason], index) => ({ importId: index + 1, disposition: 'INELIGIBLE' as const, reason }))
      .concat([{ importId: 99, disposition: 'ELIGIBLE' as never, reason: 'Eligible' }]));
    expect([...held]).toEqual(refusals.flatMap(([, , waiting], index) => waiting ? [] : [index + 1]));
  });

  it('needs all four facts', () => {
    const row = { actionType: 'DIVIDEND', exchange: 'NSE', source: 'NSE_API', parseStatus: 'PARSED', reviewStatus: 'PENDING' } as const;
    expect(isNseDividendToCheck(row)).toBe(true);
    for (const change of [{ actionType: 'RIGHTS' }, { exchange: 'BSE' }, { source: 'MANUAL' }, { parseStatus: 'NEEDS_REVIEW' }, { reviewStatus: 'APPROVED' }] as const) {
      expect(isNseDividendToCheck({ ...row, ...change } as never)).toBe(false);
    }
  });
});
