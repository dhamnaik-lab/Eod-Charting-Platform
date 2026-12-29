import { describe, expect, it, vi } from 'vitest';
import type { BuiltDailySymbol, EodDataResult } from '@/types/desktop';
import { checkLineAlertsBeyondLookback } from '@/features/alerts/lineAlertHistory';
import type { EodAlertRule } from '@/features/alerts/eodAlerts';
import { decodeRawEodData } from '@/platform/binaryEodDecoder';
import { describeScanData, readBuiltDailySymbols } from '@/features/scanner/scanSessions';
import { runCoreEodScannerBatch, runCustomFormulaScannerBatch } from '@/features/scanner/scannerRunner';
import { scannerBarsFromEodData } from '@/features/scanner/types';

const day = (index: number) => `2026-10-${String(index).padStart(2, '0')}`;

/** 25 flat days, then a last day that gaps up far above them. */
function eodData(unfinishedDate: string | null | undefined): EodDataResult {
  const bars = Array.from({ length: 26 }, (_, index) => {
    const price = index === 25 ? 150 : 100;
    return { date: day(index + 1), open: price, high: price + 1, low: price - 1, close: price, volume: 1000 };
  });
  return {
    requestedSymbol: 'ABC', requestedExchange: 'XCH', adjusted: false,
    includeDividendAdjustments: false, includeRightsAdjustments: false,
    instrument: null, bars: bars as EodDataResult['bars'], events: [],
    ...(unfinishedDate === undefined ? {} : { builtDaily: { unfinishedDate } }),
  };
}

const target = { exchange: 'XCH', symbol: 'ABC' };

describe('SCN-4 (N-15): an unfinished built day is left out of a scan', () => {
  it('drops only that day, before the look-back is cut', () => {
    const all = scannerBarsFromEodData('ABC', eodData(undefined), 5);
    expect(all.map((bar) => bar.date)).toEqual([22, 23, 24, 25, 26].map(day));
    expect(scannerBarsFromEodData('ABC', eodData(null), 5)).toEqual(all);
    expect(scannerBarsFromEodData('ABC', eodData(day(26)), 5).map((bar) => bar.date)).toEqual([21, 22, 23, 24, 25].map(day));
  });

  it.each([
    ['finished', null, [day(26)]],
    ['unfinished', day(26), []],
  ])('scans the gap of a %s day accordingly', async (_name, unfinishedDate, dates) => {
    const api = { getEodData: vi.fn(async () => eodData(unfinishedDate)) };
    const output = await runCoreEodScannerBatch(api, {
      targets: [target], scannerIds: ['gap_up'], lookbackBars: 50, databasePath: 'db', alertRules: [],
    });
    expect(output.errors).toEqual([]);
    expect(output.results.map((result) => result.date)).toEqual(dates);

    const formula = await runCustomFormulaScannerBatch(api, {
      formula: 'hot = close > 140', predicate: 'hot', targets: [target], databasePath: 'db', toDate: day(26), lookbackBars: 50,
    });
    expect(formula.errors).toEqual([]);
    expect(formula.results.map((result) => result.date)).toEqual(dates);
  });

  it.each([
    ['finished', null, [day(26)]],
    ['unfinished', day(26), []],
  ])('checks an older line on a %s day accordingly', async (_name, unfinishedDate, dates) => {
    const rule: EodAlertRule = {
      id: 'line', enabled: true, locked: true, name: 'XCH:ABC Trendline cross', scope: 'current-chart',
      conditionType: 'drawing', frequency: 'once_per_symbol_date', ...target,
      drawingId: 'd1', drawingKind: 'trendline', drawingOperator: 'crosses', drawingStatus: 'linked',
      drawingStartIndex: 0, drawingStartDate: day(1), drawingStartPrice: 120,
      drawingEndIndex: 19, drawingEndDate: day(20), drawingEndPrice: 120,
      createdAt: '2026-12-22T00:00:00.000Z', updatedAt: '2026-12-22T00:00:00.000Z',
    };
    const api = { getEodData: vi.fn(async () => eodData(unfinishedDate)) };
    const output = await checkLineAlertsBeyondLookback(api, {
      targets: [target], lookbackBars: 5, toDate: null, priceBasis: 'raw', databasePath: 'db', alertRules: [rule],
    });
    expect(output.notChecked).toEqual([]);
    expect(output.alertTriggers.map((trigger) => trigger.date)).toEqual(dates);
  });
});

describe('SCN-4 (N-05): the window names the daily bars it scanned', () => {
  const built = (symbol: string, unfinishedDate: string | null = null): BuiltDailySymbol => ({ exchange: 'XCH', symbol, unfinishedDate });

  it('says nothing when every symbol has its own daily bars', () => {
    expect(describeScanData([target], new Map(), [])).toEqual({ summary: '', warnings: [] });
  });

  it('names built bars, and the days that were left out', () => {
    const { summary, warnings } = describeScanData([target], new Map(), [built('ABC', day(26)), built('DEF')]);
    expect(summary).toBe('The last day of 1 symbol was left out, because it was imported before the day was over.');
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('not adjusted for splits or bonuses: XCH:ABC, XCH:DEF.');
    expect(warnings[1]).toMatch(/^Last day left out, .*XCH:ABC \(.*26.*\)\./);
    expect(warnings[1]).not.toContain('DEF');
    // A scan up to an earlier date never read that day.
    expect(describeScanData([target], new Map(), [built('ABC', day(26))], day(20))).toMatchObject({ summary: '' });
  });

  it('names the broker whose daily bars were scanned', () => {
    const ofBroker = { ...built('ABC'), brokerDays: { brokerName: 'Definedge', adjusted: true } };
    const { warnings } = describeScanData([target], new Map(), [ofBroker, built('DEF')]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('built from intraday data, not adjusted for splits or bonuses: XCH:DEF.');
    expect(warnings[1]).toBe('Scanned on daily bars of Definedge, which adjusts them for splits and bonuses: XCH:ABC.');
  });

  it('scans on when the list cannot be read', async () => {
    const api = { listBuiltDailySymbols: vi.fn(async () => { throw new Error('old backend'); }) };
    await expect(readBuiltDailySymbols(api, [target])).resolves.toEqual([]);
    expect(api.listBuiltDailySymbols).toHaveBeenCalledWith({ targets: [target] });
  });

  it('keeps the mark of the raw chart answer', () => {
    const metadata = new TextEncoder().encode(JSON.stringify({ ...eodData(day(26)), bars: undefined, barCount: 0 }));
    const buffer = new ArrayBuffer(24 + metadata.length);
    const view = new DataView(buffer);
    view.setUint32(0, 0x454f4449);
    view.setUint16(4, 1, true);
    view.setUint16(6, 64, true);
    [0, 24, metadata.length, 24 + metadata.length].forEach((value, index) => view.setUint32(8 + index * 4, value, true));
    new Uint8Array(buffer, 24).set(metadata);
    expect(decodeRawEodData(buffer).builtDaily).toEqual({ unfinishedDate: day(26) });
  });
});
