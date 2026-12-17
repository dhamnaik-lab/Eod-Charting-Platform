import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES,
  normalizeToolbarChartPatternPreferences,
  resolveToolbarChartPatternScanPlan,
  resolveVisibleRangeKey,
} from '@/features/chartPatterns/toolbarPreferences';
import {
  formatVisibleToolbarScanMessage,
  runVisibleToolbarChartPatternScan,
  visibleToolbarScannerIds,
} from '@/features/chartPatterns/visibleScanToolbar';
import { VISIBLE_SCAN_SCANNER_IDS } from '@/features/chartPatterns/visibleScan';
import { chartPatternScannerDefinitions } from '@/features/chartPatterns';
import { buildScannerPatternMapEntries } from '@/features/scanner/scannerPatternMap';
import type { EodBar } from '@/features/scanner/types';
import tcsDailyBars from '@/features/autoDraw/fixtures/tcsDailyAD1.v1.json';

// VS2: the toolbar's "Visible range (auto size)" mode.

const tcs = tcsDailyBars as EodBar[];
const displayBars = tcs.map(({ symbol: _symbol, ...bar }, index) => ({ ...bar, timestamp: index }));
const instrument = { exchange: 'NSE', symbol: 'TCS' };

describe('VS2: Visible range toolbar mode', () => {
  it('stores the new mode and the nested option, leaving older settings unchanged', () => {
    expect(normalizeToolbarChartPatternPreferences({ viewMode: 'visible' }).viewMode).toBe('visible');
    expect(normalizeToolbarChartPatternPreferences({ viewMode: 'visible', visibleShowNested: true }).visibleShowNested).toBe(true);
    expect('visibleShowNested' in normalizeToolbarChartPatternPreferences({ visibleShowNested: false })).toBe(false);
    expect(normalizeToolbarChartPatternPreferences(null)).toEqual(DEFAULT_TOOLBAR_CHART_PATTERN_PREFERENCES);
    expect(normalizeToolbarChartPatternPreferences({ viewMode: 'bogus' }).viewMode).toBe('current');
  });

  it('keys the scan on the first and last visible dates', () => {
    const tab = { viewport: { startIndex: 50.4, endIndex: 299.2 }, displayBars };
    expect(resolveVisibleRangeKey(tab)).toBe(`${tcs[51]!.date}:${tcs[299]!.date}`);
    expect(resolveVisibleRangeKey(null)).toBe('');
    expect(resolveVisibleRangeKey({ viewport: { startIndex: 5, endIndex: 5 }, displayBars })).toBe('');
    expect(resolveToolbarChartPatternScanPlan({ viewMode: 'visible', fullHistory: true }, '2026-01-01', 'a:b')).toEqual({
      latestBarOnly: false,
      windowStartDate: '2026-01-01',
      scope: 'visible:a:b',
    });
    // The other modes are unchanged by the new argument.
    expect(resolveToolbarChartPatternScanPlan({ viewMode: 'history', fullHistory: false }, '2026-01-01', 'a:b').scope)
      .toBe('history:2026-01-01');
  });

  it('scans the chart bars on screen and returns Pattern Map entries drawn in full (real TCS bars)', () => {
    const outcome = runVisibleToolbarChartPatternScan({
      instrument,
      displayBars,
      viewport: { startIndex: 50, endIndex: 299 },
      scannerIds: [...VISIBLE_SCAN_SCANNER_IDS, 'chart_cup_with_handle'],
      prefs: { sensitivity: 'aggressive' },
    });
    expect(outcome.kind).toBe('ok');
    if (outcome.kind !== 'ok') return;
    expect(outcome.results.length).toBeGreaterThan(1);
    for (const result of outcome.results) {
      expect(result.history).toEqual({ firstMatchedDate: result.date, lastMatchedDate: result.date, matchCount: 1 });
      expect(result.date <= '2026-12-16').toBe(true);
    }
    const doubleBottoms = runVisibleToolbarChartPatternScan({
      instrument,
      displayBars,
      viewport: { startIndex: 50, endIndex: 299 },
      scannerIds: ['chart_double_bottom', 'chart_cup_with_handle'],
      prefs: { sensitivity: 'aggressive' },
    });
    expect(doubleBottoms.kind === 'ok' && doubleBottoms.results.some((result) =>
      result.chartPattern?.pivots?.map((pivot) => pivot.date).join() === '2026-07-01,2026-09-29')).toBe(true);
    const entries = buildScannerPatternMapEntries(
      outcome.results,
      new Map(chartPatternScannerDefinitions.map((def) => [def.id, def])),
      { family: 'all', direction: 'all', priority: 'all', status: 'all' },
    );
    expect(entries).toHaveLength(outcome.results.length);
    expect(entries.every((entry) => entry.geometry)).toBe(true);
  });

  it('applies the sensitivity floor and reports unsupported selections and missing bars', () => {
    const all = runVisibleToolbarChartPatternScan({
      instrument, displayBars, viewport: { startIndex: 50, endIndex: 299 },
      scannerIds: VISIBLE_SCAN_SCANNER_IDS, prefs: { sensitivity: 'aggressive' },
    });
    const conservative = runVisibleToolbarChartPatternScan({
      instrument, displayBars, viewport: { startIndex: 50, endIndex: 299 },
      scannerIds: VISIBLE_SCAN_SCANNER_IDS, prefs: { sensitivity: 'conservative' },
    });
    if (all.kind !== 'ok' || conservative.kind !== 'ok') throw new Error('expected results');
    expect(conservative.results.every((result) => (result.chartPattern?.qualityScore ?? 0) >= 75)).toBe(true);

    expect(visibleToolbarScannerIds(['chart_cup_with_handle', 'chart_double_top'])).toEqual(['chart_double_top']);
    expect(runVisibleToolbarChartPatternScan({
      instrument, displayBars, viewport: { startIndex: 50, endIndex: 299 },
      scannerIds: ['chart_cup_with_handle'], prefs: { sensitivity: 'aggressive' },
    })).toEqual({ kind: 'no-supported-patterns' });
    expect(runVisibleToolbarChartPatternScan({
      instrument, displayBars, viewport: null,
      scannerIds: VISIBLE_SCAN_SCANNER_IDS, prefs: { sensitivity: 'aggressive' },
    })).toEqual({ kind: 'too-few-bars' });
  });

  it('words the toast for each outcome', () => {
    expect(formatVisibleToolbarScanMessage({ kind: 'ok', results: [] }, 'NSE:TCS', 'D', 'conservative'))
      .toBe('No chart patterns in the visible range of NSE:TCS (quality 75+).');
    expect(formatVisibleToolbarScanMessage({ kind: 'too-few-bars' }, 'NSE:TCS', 'D', 'aggressive'))
      .toContain('Too few bars');
    expect(formatVisibleToolbarScanMessage({ kind: 'no-supported-patterns' }, 'NSE:TCS', 'D', 'aggressive'))
      .toContain('None of the selected patterns');
    const two = { kind: 'ok' as const, results: [{}, {}] as never[] };
    expect(formatVisibleToolbarScanMessage(two, 'NSE:TCS', 'D', 'aggressive'))
      .toBe('2 chart patterns in the visible range of NSE:TCS. Click again to remove.');
  });
});
