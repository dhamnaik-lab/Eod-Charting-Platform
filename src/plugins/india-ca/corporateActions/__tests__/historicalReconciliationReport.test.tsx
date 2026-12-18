import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CorporateActionHistoricalReport } from '@/platform/types';
import { HistoricalReportSummary, reportRows } from '../reconciliation/HistoricalReconciliationReport';

const ledgerRow = {
  actionId: 1, exchange: 'NSE', symbol: 'ABC', actionType: 'DIVIDEND', exDate: '2026-01-05',
  storedFactor: 1.05, comparisonFactor: 1.04, importIds: [5, 6], outcome: 'CONFLICTING',
  reason: 'CURRENT_RAW_BASIS_DIFFERS', owner: 'Reviewer', nextAction: 'Compare ledger basis.',
  previousDate: '2026-01-02', previousClose: 100,
} as const;
const report: CorporateActionHistoricalReport = {
  databasePath: 'fixture', databaseId: 'db', ruleVersion: 'CA_HISTORY_V1', build: { buildNumber: '1' },
  eventCount: 0, componentCount: 0, approvedLinkCount: 2, revokedActionCount: 1,
  sourceOutcomes: {}, ledgerOutcomes: { CONFLICTING: 1, REPRODUCIBLE: 1 },
  coverage: [{ exchange: 'NSE', source: 'NSE_API', earliest: '2026-01-01', latest: '2026-01-09', ranges: 2 }],
  ledger: [{ ...ledgerRow, importIds: [5, 6] }, { ...ledgerRow, actionId: 2, importIds: [], outcome: 'REPRODUCIBLE' }],
  imports: [],
};

describe('Historical reconciliation report', () => {
  it('keeps ledger actions, links and revocations distinct in the summary', () => {
    const html = renderToStaticMarkup(<HistoricalReportSummary report={report} />);
    for (const text of ['fixture', 'CA_HISTORY_V1', '2 ledger links', '2 ledger actions', '1 revocation records',
      'conflicting 1', 'reproducible 1', '2026-01-01 to 2026-01-09']) expect(html).toContain(text);
  });
  it('preserves the ranked exception order and keeps source scope available', () => {
    expect(reportRows(report, 'exceptions')).toEqual([report.ledger[0]]);
    expect(reportRows(report, 'ledger')).toBe(report.ledger);
    expect(reportRows(report, 'imports')).toBe(report.imports);
  });
});
