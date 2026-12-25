import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { describeUncheckedAlert } from '@/features/alerts/alertScanPlan';
import type { EodAlertRule } from '@/features/alerts/eodAlerts';
import { formatNativeScannerStatus, type NativeScannerRunOutcome } from '@/features/scanner/nativeScannerRun';
import { describeScanData } from '@/features/scanner/scanSessions';
import { describeCalculatedPrices, groupScanWarnings, isTooFewBarsWarning } from '@/features/scanner/scanWarnings';
import { runCoreEodScannerBatch } from '@/features/scanner/scannerRunner';
import type { EodDataResult } from '@/platform';

const shortTexts = [
  'NSE:ADD has fewer than 2 completed bars.',
  'NSE:ADD has no completed bars at or before the requested window start.',
  'NSE:ADD has no completed bars at or before the requested date.',
  'NSE:ACOL has 5 completed bar(s); no selected rule can be evaluated yet (shortest needs 20).',
  'NSE_INDEX:NIFTY 50 has 30 completed bar(s); no selected rule has enough warm-up data.',
];

describe('scan warnings', () => {
  it('puts symbols with too few bars in one closed group', () => {
    expect(groupScanWarnings(shortTexts)).toEqual({
      attention: [],
      information: [{ title: '5 symbols have too few bars for this scan', warnings: shortTexts }],
    });
    expect(groupScanWarnings(shortTexts.slice(0, 1)).information[0]!.title).toBe('1 symbol has too few bars for this scan');
  });

  it('counts the symbols without the latest bar, also when the list is shortened', () => {
    const symbols = Array.from({ length: 182 }, (_, index) => `S${index}`);
    const targets = symbols.map((symbol) => ({ exchange: 'NSE', symbol }));
    const behind = new Map(symbols.map((symbol) => [symbol, '2026-12-18']));
    const session = { latest: '2026-12-22', previous: '2026-12-21', behind };
    const { warnings } = describeScanData(targets, new Map([['NSE', session]]), [{ exchange: 'NSE', symbol: 'S1' } as never]);
    const grouped = groupScanWarnings(warnings);
    expect(grouped.attention).toEqual([]);
    expect(grouped.information.map((group) => group.title)).toEqual([
      '182 symbols have no NSE bar for 22 Dec 2026',
      '1 symbol has daily bars built from intraday data',
    ]);
    expect(grouped.information.flatMap((group) => group.warnings)).toEqual(warnings);
  });

  it('keeps everything else in view, in order, and loses nothing', () => {
    const attention = [
      describeUncheckedAlert({ name: 'A has fewer than 2 completed bars' } as EodAlertRule, 'its drawing was deleted'),
      'NSE:BAD: the bar of 2026-12-21 has impossible prices (high 9, low 11).',
      'NSE:X: Adjusted EOD store is missing, stale, or corrupt for NSE:X.',
      'NSE:ADD has invalid or non-chronological raw bars.',
      'A text nobody has seen before.',
    ];
    const warnings = [attention[0]!, shortTexts[0]!, ...attention.slice(1)];
    const grouped = groupScanWarnings(warnings);
    expect(grouped.attention).toEqual(attention);
    expect(grouped.information.flatMap((group) => group.warnings)).toEqual([shortTexts[0]]);
    expect(groupScanWarnings([])).toEqual({ attention: [], information: [] });
  });

  it('recognizes the texts that the scanners really give', async () => {
    const output = await runCoreEodScannerBatch(
      { getEodData: async () => ({ instrument: null, bars: [] }) as unknown as EodDataResult },
      { targets: [{ exchange: 'NSE', symbol: 'ADD' }], scannerIds: ['high_52w'], lookbackBars: 800 },
    );
    expect(output.errors).toHaveLength(1);
    expect(isTooFewBarsWarning(output.errors[0]!)).toBe(true);
    const rust = readFileSync('src-tauri-shell/src/native_scanner/scan.rs', 'utf8');
    for (const text of [
      'has fewer than 2 completed bars.',
      'has no completed bars at or before the requested window start.',
      'has no completed bars at or before the requested date.',
      'completed bar(s); no selected rule can be evaluated yet (shortest needs {needed}).',
      'completed bar(s); no selected rule has enough warm-up data.',
    ]) expect(rust, text).toContain(text);
  });

  it('calls a native scan incomplete only for a failure or an unexplained skip', () => {
    const status = (errors: string[], skipped: number, failed = 0) => formatNativeScannerStatus({
      backend: 'native', results: [], alertTriggers: [], errors, scannedSymbols: 9, cancelled: false,
      nativeCounts: { targets: 9, matched: 0, noMatch: 9 - skipped - failed, skipped, failed },
    } satisfies NativeScannerRunOutcome, 9);
    expect(status(shortTexts, 5)).toMatch(/^Native scan: .*5 skipped/);
    expect(status(shortTexts, 6)).toMatch(/^Native scan \(incomplete\)/);
    expect(status(['NSE:ADD has invalid or non-chronological raw bars.'], 1)).toMatch(/^Native scan \(incomplete\)/);
    expect(status(shortTexts, 5, 1)).toMatch(/^Native scan \(incomplete\)/);
  });

  it('names every symbol with calculated prices, for information', () => {
    const targets = Array.from({ length: 1200 }, (_, index) => ({ exchange: 'NSE', symbol: `S${index}` }));
    expect(describeCalculatedPrices(undefined)).toEqual([]);
    const warnings = describeCalculatedPrices([...targets, targets[0]!]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(': NSE:S0, NSE:S1, ');
    expect(warnings[0]).toContain(', NSE:S1199.');
    expect(groupScanWarnings(warnings)).toEqual({
      attention: [],
      information: [{ title: '1,200 symbols have adjusted prices calculated from the raw file', warnings }],
    });
  });
});
