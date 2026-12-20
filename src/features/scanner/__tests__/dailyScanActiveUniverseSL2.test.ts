import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DAILY_SCAN_ACTIVE_SESSIONS,
  DAILY_SCAN_SYMBOL_LIST_LIMIT,
  formatDailyScanDate,
  formatDailyScanSummary,
  listDailyScanUniverse,
} from '@/features/scanner/dailyScan';
import { pluginHost } from '@/plugins/hostRuntime';
import type { RecentlyTradedSymbols } from '@/types/desktop';

afterEach(async () => {
  await pluginHost.unregister('daily-scan-series-profile-test');
});

const stageCounts = {
  total: 3, forming: 1, nearBreakout: 1, freshBreakout: 1, retest: 0, targetReached: 0, failedExpired: 0,
};

function listing(overrides: Partial<RecentlyTradedSymbols> = {}): RecentlyTradedSymbols {
  return {
    symbols: [
      { symbol: 'MAINCO', exchange: 'NSE', name: 'Main Company' },
      { symbol: 'NIFTY 50', exchange: 'NSE_INDEX', name: 'Nifty 50' },
    ],
    listedCount: 3,
    excludedCount: 1,
    sessions: 10,
    cutoffs: [
      { exchange: 'NSE', latestDate: '2026-12-11', cutoffDate: '2026-11-30', basis: 'sessions', listed: 2, excluded: 1 },
      { exchange: 'NSE_INDEX', latestDate: '2026-12-11', cutoffDate: '2026-11-27', basis: 'sessions', listed: 1, excluded: 0 },
    ],
    ...overrides,
  };
}

describe('SL-2: whole-exchange Daily Scan covers recently traded symbols only', () => {
  it('asks for symbols traded in the last 10 sessions and keeps indices', async () => {
    const listRecentlyTradedSymbols = vi.fn().mockResolvedValue(listing());
    const universe = await listDailyScanUniverse({ listRecentlyTradedSymbols }, 'NSE');

    expect(DAILY_SCAN_ACTIVE_SESSIONS).toBe(10);
    expect(listRecentlyTradedSymbols).toHaveBeenCalledWith({
      exchange: 'NSE',
      seriesFilter: 'nseEquity',
      sessions: 10,
      limit: DAILY_SCAN_SYMBOL_LIST_LIMIT,
    });
    expect(universe.targets).toEqual([
      { symbol: 'MAINCO', exchange: 'NSE', name: 'Main Company' },
      { symbol: 'NIFTY 50', exchange: 'NSE_INDEX', name: 'Nifty 50' },
    ]);
    expect(universe.listedCount).toBe(3);
    expect(universe.inactiveCount).toBe(1);
    expect(universe.activeSince).toBe('2026-11-30');
  });

  it('lists every series for BSE and reports no cutoff when bar dates are unknown', async () => {
    const listRecentlyTradedSymbols = vi.fn().mockResolvedValue(listing({
      excludedCount: 0,
      cutoffs: [{ exchange: 'BSE', latestDate: null, cutoffDate: null, basis: 'unknown', listed: 2, excluded: 0 }],
    }));
    const universe = await listDailyScanUniverse({ listRecentlyTradedSymbols }, 'BSE');

    expect(listRecentlyTradedSymbols.mock.calls[0]![0].seriesFilter).toBe('all');
    expect(universe.inactiveCount).toBe(0);
    expect(universe.activeSince).toBeNull();
  });

  it('uses all series for non-India exchanges and respects plugin defaultScannerSeriesFilter', async () => {
    const listRecentlyTradedSymbols = vi.fn().mockResolvedValue(listing({
      excludedCount: 0,
      cutoffs: [],
    }));
    await listDailyScanUniverse({ listRecentlyTradedSymbols }, 'CRYPTO');
    expect(listRecentlyTradedSymbols.mock.calls[0]![0].seriesFilter).toBe('all');

    await listDailyScanUniverse({ listRecentlyTradedSymbols }, 'NASDAQ');
    expect(listRecentlyTradedSymbols.mock.calls[1]![0].seriesFilter).toBe('all');

    pluginHost.register({
      manifest: {
        id: 'daily-scan-series-profile-test',
        name: 'Daily Scan Series Profile Test',
        version: '1.0.0',
        type: 'ui-window',
        status: 'bundled',
        description: 'Test defaultScannerSeriesFilter',
        capabilities: [],
      },
      externalLoadingSupported: false,
      defaultEnabled: true,
      instance: {
        onload: (ctx) => {
          ctx.registerExchangeProfile({
            exchange: 'CUSTOM_EQ',
            label: 'Custom EQ',
            defaultScannerSeriesFilter: 'nseEq',
          });
        },
      },
    });
    await pluginHost.startPlugin('daily-scan-series-profile-test');

    await listDailyScanUniverse({ listRecentlyTradedSymbols }, 'CUSTOM_EQ');
    expect(listRecentlyTradedSymbols.mock.calls[2]![0].seriesFilter).toBe('nseEq');
  });

  it('refuses a blank exchange before calling the backend', async () => {
    const listRecentlyTradedSymbols = vi.fn();
    await expect(listDailyScanUniverse({ listRecentlyTradedSymbols }, ' ')).rejects.toThrow('Select an exchange');
    expect(listRecentlyTradedSymbols).not.toHaveBeenCalled();
  });

  it('says in the summary how many symbols were left out, and nothing when none were', () => {
    const summary = formatDailyScanSummary({
      symbolCount: 3269,
      totalSymbols: 3269,
      stageCounts,
      alertCount: 0,
      inactiveCount: 56,
      activeSince: '2026-11-30',
    });
    expect(summary).toBe(
      'Daily Scan: 3,269 symbols, 1 forming, 1 near breakout, 1 fresh breakout, 0 alerts.'
        + ' Left out 56 symbols not traded in the last 10 sessions (no bar since 30 Nov 2026).',
    );
    const none = formatDailyScanSummary({ symbolCount: 3325, stageCounts, alertCount: 0, inactiveCount: 0 });
    expect(none).toBe('Daily Scan: 3,325 symbols, 1 forming, 1 near breakout, 1 fresh breakout, 0 alerts.');
    expect(formatDailyScanDate('2026-01-05')).toBe('5 Jan 2026');
    expect(formatDailyScanDate('not a date')).toBe('not a date');
  });

  it('wires the recent-trading universe into the Daily Scan run and its Scan label', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
    const run = source.slice(source.indexOf('const handleRun = async'), source.indexOf('const handleRunAlertScan = async'));
    expect(run).toContain('const dailyUniverse = dailyWholeExchange ? await listDailyScanUniverse(api, exchange) : null;');
    expect(run).toContain('inactiveCount: dailyUniverse.inactiveCount, activeSince: dailyUniverse.activeSince');
    expect(source).toContain('setDailyExchangeSymbolCount(universe.targets.length)');
    const desktop = readFileSync(resolve(process.cwd(), 'src/platform/tauriDesktop.ts'), 'utf8');
    expect(desktop).toContain("tauriInvoke('list_recently_traded_symbols', { input })");
  });
});
