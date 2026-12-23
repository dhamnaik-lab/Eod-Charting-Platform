import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { EodDataResult, InstrumentSummary, RecentlyTradedSymbols } from '@/types/desktop';
import type { AppSettings } from '@/features/app/appSettingsService';
import type { EodAlertRule } from '@/features/alerts/eodAlerts';
import { describeSkippedAlertDays, recordCheckedAlerts } from '@/features/alerts/alertCheckLog';
import { selectCheckedAlertRules } from '@/features/alerts/alertScanPlan';
import { describeSymbolCut, describeTargetsBehind, readScanSessions } from '@/features/scanner/scanSessions';
import { DEFAULT_LOOKBACK_BARS, DEFAULT_MAX_SYMBOLS, MIN_LOOKBACK_BARS } from '@/features/scanner/scannerRunConfig';
import { normalizeScannerWorkspaceConfig, type ScannerWorkspaceConfig } from '@/features/scanner/scannerWorkspace';
import { FORMULA_TARGET_LIMIT, runCoreEodScannerBatch } from '@/features/scanner/scannerRunner';
import { chartPatternScannerDefinitions } from '@/features/chartPatterns';
import { rankDailyMarketResults } from '@/plugins/scanner/dailyMarketScanners';
import type { ScannerResult } from '@/plugins/scanner/types';

// SCN-3: scanner audit findings N-08, N-09, N-14, N-20, S-01, S-02, S-09, S-13, S-14, S-16, S-21.

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const NSE = (symbol: string) => ({ exchange: 'NSE', symbol });

/** An exchange whose latest session is 22 Dec 2026 (Tuesday) and the one before it 21 Dec. */
function sessionsApi(excluded: Array<{ exchange: string; symbol: string; lastDate: string }>, basis: 'sessions' | 'calendar' = 'sessions') {
  return {
    listRecentlyTradedSymbols: vi.fn(async ({ sessions }: { sessions: number }) => ({
      symbols: [], listedCount: 0, excludedCount: excluded.length, sessions, excluded,
      cutoffs: ['NSE', 'NSE_INDEX'].map((exchange) => ({
        exchange, latestDate: '2026-12-22', cutoffDate: sessions === 1 ? '2026-12-22' : '2026-12-21', basis, listed: 0, excluded: 0,
      })),
    }) as unknown as RecentlyTradedSymbols),
  };
}

describe('N-08: symbols without a bar for the latest session are named', () => {
  it('counts only scanned symbols and gives each last bar', async () => {
    const api = sessionsApi([
      { exchange: 'NSE', symbol: 'OLD', lastDate: '2026-12-10' },
      { exchange: 'NSE', symbol: 'NOTSCANNED', lastDate: '2026-12-10' },
    ]);
    const targets = [NSE('OLD'), NSE('NEW'), { exchange: 'NSE_INDEX', symbol: 'NIFTY' }];
    const sessions = await readScanSessions(api, targets);
    expect(api.listRecentlyTradedSymbols).toHaveBeenCalledTimes(2);
    expect(describeTargetsBehind(targets, sessions)).toEqual({
      summary: '1 symbol has no bar for the latest NSE session, 22 Dec 2026: their matches are from an older day.',
      warnings: ['No NSE bar for 22 Dec 2026, with each last bar: OLD (10 Dec 2026).'],
    });
    expect(describeTargetsBehind([NSE('NEW')], sessions)).toEqual({ summary: '', warnings: [] });
  });

  it('does not stop a scan when the dates cannot be read', async () => {
    const failing = { listRecentlyTradedSymbols: async () => { throw new Error('locked'); } };
    expect((await readScanSessions(failing, [NSE('A')])).size).toBe(0);
  });
});

describe('N-14: days on which an alert was not checked are named once', () => {
  const rule = (id: string, patch: Partial<EodAlertRule> = {}): EodAlertRule => ({
    id, enabled: true, locked: true, name: id, scope: 'current-chart', conditionType: 'price', frequency: 'once_per_symbol_date',
    exchange: 'NSE', symbol: 'X', priceField: 'close', operator: 'crosses_above', value: 1, createdAt: '', updatedAt: '', ...patch,
  });
  const rules = [rule('cross'), rule('level', { operator: 'above' }), rule('any', { scope: 'any-scanned-symbol' })];
  const settings = (log: Record<string, string>) => ({
    eodAlertRules: rules, pluginConfigurations: { 'eod.alerts': { checkedThrough: log }, other: { kept: 1 } },
  }) as unknown as AppSettings;
  const scope = { exchange: 'NSE', universe: 'daily:NSE' };

  it('names crossings after a skipped day, not levels, other scans or the next trading day', async () => {
    const sessions = await readScanSessions(sessionsApi([]), [NSE('X')]);
    const skipped = (log: Record<string, string>) => describeSkippedAlertDays(settings(log), rules, scope, sessions);
    expect(skipped({ cross: '2026-12-18', level: '2026-12-18', 'any|daily:NSE': '2026-12-18' })).toEqual([
      'Not checked on the trading days between 18 Dec 2026 and 22 Dec 2026: "cross", "any". To check one of those days, set To date to it and run the alert scan.',
    ]);
    expect(skipped({ cross: '2026-12-21', 'any|first-500:NSE': '2026-12-01' })).toEqual([]);
    expect(skipped({})).toEqual([]);

    const recorded = recordCheckedAlerts(settings({ cross: '2026-12-18', deleted: '2026-12-01' }), rules, scope, sessions);
    expect(recorded.pluginConfigurations).toEqual({
      'eod.alerts': { checkedThrough: { cross: '2026-12-22', 'any|daily:NSE': '2026-12-22' } }, other: { kept: 1 },
    });
    expect(describeSkippedAlertDays(recorded, rules, scope, sessions)).toEqual([]);
    expect(recordCheckedAlerts(recorded, rules, scope, sessions)).toBe(recorded);
  });

  it('says nothing when the exchange has no session list, because weekends would look skipped', async () => {
    const sessions = await readScanSessions(sessionsApi([], 'calendar'), [NSE('X')]);
    expect(describeSkippedAlertDays(settings({ cross: '2026-12-18' }), rules, scope, sessions)).toEqual([]);
  });

  it('counts a rule as checked only when the scan evaluated it', () => {
    const all = [
      rule('here'), rule('elsewhere', { symbol: 'Y' }), rule('off', { enabled: false }), rule('unread', { symbol: 'Z' }),
      rule('stage', { conditionType: 'pattern_stage', scope: 'any-scanned-symbol' }),
      rule('match', { conditionType: 'scanner_match', scope: 'any-scanned-symbol', scannerId: 'gap_up' }),
    ];
    const scan = { targets: [NSE('X'), NSE('Z')], scannerIds: ['inside_bar'], includesChartPatterns: false,
      unreadTargets: [{ ...NSE('Z'), reason: 'locked' }], notChecked: [] };
    expect(selectCheckedAlertRules(all, scan).map((item) => item.id)).toEqual(['here']);
    expect(selectCheckedAlertRules(all, { ...scan, includesChartPatterns: true, scannerIds: ['gap_up'] }).map((item) => item.id))
      .toEqual(['here', 'stage', 'match']);
  });
});

function row(symbol: string, scannerId: string, values: ScannerResult['values'], date = '2026-12-22'): ScannerResult {
  return { symbol, scannerId, values, date, exchange: 'NSE', scannerName: scannerId, categoryId: '', categoryName: '',
    matched: true, generatedAt: '' } as ScannerResult;
}

it('S-01: gainers, losers and volume surges are listed largest first, and other rows keep their place', () => {
  const rows = [
    row('A', 'top_gainers', { change_pct: 0.01 }), row('N', 'nr7', { range: 1 }), row('B', 'top_gainers', { change_pct: 8 }),
    row('OLD', 'top_gainers', { change_pct: 20 }, '2026-12-01'), row('C', 'top_gainers', { change_pct: 3 }),
    row('L1', 'top_losers', { change_pct: -1 }), row('L2', 'top_losers', { change_pct: -9 }),
    row('V1', 'volume_surge', { vol_ratio: 2 }), row('V2', 'volume_surge', { vol_ratio: 5 }),
  ];
  expect(rankDailyMarketResults(rows).map((item) => item.symbol)).toEqual(['B', 'N', 'C', 'OLD', 'A', 'L2', 'L1', 'V2', 'V1']);
});

it('S-02: a Run on a long list says how many symbols it left out', async () => {
  const api = { listSymbols: vi.fn(async () => Array.from({ length: 2300 }, () => ({}) as InstrumentSummary)) };
  const options = { universeSource: 'symbol-list', exchange: 'NSE', maxSymbols: 500 };
  expect(await describeSymbolCut(api, options, 500)).toContain('the first 500 of 2,300 symbols, A to Z.');
  expect(await describeSymbolCut(api, options, 2300)).toBe('');
  expect(await describeSymbolCut(api, options, 120)).toBe('');
  expect(await describeSymbolCut(api, { ...options, universeSource: 'watchlists' }, 500)).toBe('');
});

describe('S-13: impossible prices are reported, not turned into matches', () => {
  const run = (bars: Array<[open: number, high: number, low: number, close: number]>) => runCoreEodScannerBatch({
    getEodData: async () => ({
      instrument: null, bars: bars.map(([open, high, low, close], index) => ({ date: `2026-12-${21 + index}`, open, high, low, close, volume: 1 })),
    }) as unknown as EodDataResult,
  }, { targets: [NSE('BAD')], scannerIds: ['gap_up', 'gap_down', 'inside_bar'], lookbackBars: 800 });

  it('refuses a gap from a price of 0 and a bar with its high below its low', async () => {
    const zero = await run([[0, 0, 0, 0], [10, 11, 9, 10]]);
    expect(zero.results).toEqual([]);
    expect(zero.errors).toEqual(['NSE:BAD: Gap Up cannot be measured: the previous bar has a high of 0.']);
    const inverted = await run([[10, 9, 11, 10], [12, 13, 11, 12]]);
    expect(inverted.results).toEqual([]);
    expect(inverted.errors[0]).toContain('the bar of 2026-12-21 has impossible prices (high 9, low 11)');
    expect((await run([[10, 11, 9, 10], [12, 13, 11.5, 12]])).results).toHaveLength(1);
  });
});

it('S-14: settings and the window share one set of limits', () => {
  expect([DEFAULT_LOOKBACK_BARS, MIN_LOOKBACK_BARS, DEFAULT_MAX_SYMBOLS, FORMULA_TARGET_LIMIT]).toEqual([800, 20, 500, 50]);
  const defaults = { lookbackBars: 800, maxSymbols: 500, minScore: 0 } as ScannerWorkspaceConfig;
  expect(normalizeScannerWorkspaceConfig({ lookbackBars: 2 }, defaults).lookbackBars).toBe(20);
  expect(normalizeScannerWorkspaceConfig({ lookbackBars: null }, defaults).lookbackBars).toBeNull();
  expect(source('src/features/app/appSettingsService.ts')).toContain('maxSymbols: DEFAULT_MAX_SYMBOLS,');
});

it('S-21: no rule text says that its pattern is not drawn', () => {
  expect(chartPatternScannerDefinitions.filter((definition) => /does not draw/i.test(definition.limitations ?? ''))).toEqual([]);
});

it('N-09, N-20 and S-09: the window states the Win % rule, lists every warning and keeps rows without a score', () => {
  const window = source('src/components/ScannerWindow.tsx');
  expect(window.match(/title=\{WIN_RATE_RULE\}/g)).toHaveLength(3);
  expect(window).toContain('A day that only touches the stop is not a loss');
  expect(window).not.toContain('errors.slice(0, 12)');
  expect(window).toContain("navigator.clipboard.writeText(errors.join('\\n'))");
  expect(window).toContain("if (typeof effectiveScore === 'number' && effectiveScore < options.minScore) return false;");
});
