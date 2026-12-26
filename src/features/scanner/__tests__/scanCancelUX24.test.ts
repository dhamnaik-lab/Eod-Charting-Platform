import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { selectCheckedAlertRules } from '@/features/alerts/alertScanPlan';
import type { EodAlertRule } from '@/features/alerts/eodAlerts';
import { formatDailyScanSummary } from '@/features/scanner/dailyScan';
import { formatScoringCancelledStatus, patternStageAlertsWereChecked } from '@/features/scanner/scanCancel';

// UX-24: a Cancel while the chart patterns are scored is a cancelled scan.

const window = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8').replace(/\r\n/g, '\n');

const rule = (id: string, patch: Partial<EodAlertRule>): EodAlertRule => ({
  id, enabled: true, locked: false, name: id, scope: 'any-scanned-symbol', conditionType: 'price',
  frequency: 'once_per_symbol_date', exchange: '', symbol: '', priceField: 'close', operator: 'above', value: 1,
  createdAt: '2026-12-22T00:00:00.000Z', updatedAt: '2026-12-22T00:00:00.000Z', ...patch,
} as EodAlertRule);

describe('UX-24 a scan cancelled during scoring', () => {
  it('says cancelled in the status and keeps the matches found', () => {
    expect(formatScoringCancelledStatus(12)).toBe('Scan cancelled while scoring chart patterns; 12 matches kept without scores.');
    expect(formatScoringCancelledStatus(1)).toContain('1 match kept');
    // The window uses it when only the scoring was cancelled, and still shows the results.
    expect(window).toMatch(/enrichmentCancelled && !output\.cancelled\n\s+\? formatScoringCancelledStatus\(finalResults\.length\)/);
    expect(window).toContain('setResults(finalResults);');
  });

  it('says cancelled in the Daily Scan summary', () => {
    const summary = formatDailyScanSummary({
      symbolCount: 500, stageCounts: { forming: 3, nearBreakout: 2, freshBreakout: 1 } as never, alertCount: 0, cancelled: true,
    });
    expect(summary.startsWith('Daily Scan cancelled:')).toBe(true);
    expect(window).toMatch(/showDailyScanOutcome\(\n\s+finalResults,\n\s+allAlertTriggers\.length,\n\s+output\.cancelled \|\| enrichmentCancelled,/);
  });

  it('does not record pattern stage alerts as checked when they were not evaluated', () => {
    expect(patternStageAlertsWereChecked(3, false)).toBe(true);
    expect(patternStageAlertsWereChecked(3, true)).toBe(false);
    expect(patternStageAlertsWereChecked(0, false)).toBe(false);
    expect(window).toContain('includesChartPatterns: patternStageAlertsWereChecked(runChartPatternIds.length, enrichmentCancelled),');

    const rules = [rule('price', {}), rule('stage', { conditionType: 'pattern_stage' })];
    const scan = { targets: [{ exchange: 'NSE', symbol: 'AAA' }], scannerIds: [], unreadTargets: [], notChecked: [] };
    const finished = selectCheckedAlertRules(rules, { ...scan, includesChartPatterns: patternStageAlertsWereChecked(2, false) });
    const cancelled = selectCheckedAlertRules(rules, { ...scan, includesChartPatterns: patternStageAlertsWereChecked(2, true) });
    expect(finished.map((item) => item.id)).toEqual(['price', 'stage']);
    // The price alert was evaluated by the scan itself, so it stays recorded.
    expect(cancelled.map((item) => item.id)).toEqual(['price']);
  });
});
