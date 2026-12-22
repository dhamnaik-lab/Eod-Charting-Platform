import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartSignalRule } from '@/engine/types';
import type { EodDataResult } from '@/platform';
import {
  applyEodAlertTriggersToRules,
  evaluatePriceEodAlertRules,
  formatAlertFrequency,
  normalizeEodAlertRules,
  type EodAlertRule,
} from '@/features/alerts/eodAlerts';
import { runCoreEodScannerBatch } from '@/features/scanner/scannerRunner';
import { compileNativeCustomSignalRules } from '@/features/scanner/nativeCustomSignals';
import {
  normalizeSignalRules,
  resetSignalRulesForTests,
  restoreSignalRules,
  saveSignalRules,
} from '@/features/signals/signalRules';
import { ACTIVE_CUSTOM_SIGNAL_SCANNER_ID, selectScannableSignalRules } from '@/plugins/scanner/signalScanners';
import { useUiStore } from '@/store/uiStore';

// SCN-2: scanner audit findings S-04, S-05, S-06, N-07, N-18 and N-23.

const platform = vi.hoisted(() => ({ saved: {} as Record<string, unknown>, failWrites: false }));
vi.mock('@/platform', async (importOriginal) => {
  const api = {
    getAppProfileSettings: async () => structuredClone(platform.saved),
    saveAppProfileSettings: async (next: Record<string, unknown>) => {
      if (platform.failWrites) throw new Error('disk is full');
      platform.saved = structuredClone(next);
    },
  };
  return { ...await importOriginal<object>(), getDesktopApi: () => api, requireDesktopApi: () => api };
});

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const signal = (patch: Partial<ChartSignalRule> = {}): ChartSignalRule => ({
  id: 'r1', label: 'Close over 100', enabled: true, conditionType: 'crosses_above',
  seriesA: { source: 'close' }, seriesB: { staticValue: 100 }, ...patch,
});
const chartEma9 = '0b0f5b1e-chart-ema';

describe('S-04: a signal on an indicator the Scanner does not have is refused and named', () => {
  it('sets the rule aside, names the indicator and scans the others', () => {
    const { rules, refused } = selectScannableSignalRules(
      [
        signal(),
        signal({ id: 'r2', label: 'EMA 9 over 100', seriesA: { indicatorId: chartEma9 } }),
        signal({ id: 'r3', label: 'Gone', seriesB: { indicatorId: 'deleted' } }),
        signal({ id: 'r4', label: 'RSI', seriesA: { indicatorId: 'rsi_14', plotKey: 'rsi' } }),
        signal({ id: 'r5', label: 'Off', enabled: false, seriesA: { indicatorId: chartEma9 } }),
      ],
      (id) => (id === chartEma9 ? 'EMA 9' : undefined),
    );
    expect(rules.map((rule) => rule.id)).toEqual(['r1', 'r4', 'r5']);
    expect(refused).toHaveLength(2);
    expect(refused[0]).toContain('"EMA 9 over 100" was not scanned: the Scanner cannot calculate EMA 9 from your chart.');
    expect(refused[1]).toContain('an indicator that is no longer on a chart');
  });

  it('gives no match in TypeScript and never starts natively as a rule on the close', async () => {
    const rule = signal({ seriesA: { indicatorId: chartEma9 } });
    expect(compileNativeCustomSignalRules([rule])).toBeNull();
    const output = await runCoreEodScannerBatch(apiWithCloses([99, 101]), {
      targets: [{ exchange: 'NSE', symbol: 'X' }], scannerIds: [ACTIVE_CUSTOM_SIGNAL_SCANNER_ID],
      lookbackBars: 800, signalRules: [rule],
    });
    expect(output.results).toEqual([]);
  });
});

function apiWithCloses(closes: number[]) {
  return {
    getEodData: async () => ({
      instrument: null, bars: closes.map((close, index) => ({
        date: `2026-12-${String(21 + index).padStart(2, '0')}`, open: close, high: close, low: close, close, volume: 1,
      })),
    }) as unknown as EodDataResult,
  };
}

describe('S-06: the alert scan uses the custom signal rules', () => {
  it('fires an alert on a custom signal match when the rules are passed, as the window now does', async () => {
    const alert: EodAlertRule = {
      id: 'a', enabled: true, locked: true, name: 'Custom signals', scope: 'any-scanned-symbol', conditionType: 'scanner_match',
      frequency: 'once_per_symbol_date', scannerId: ACTIVE_CUSTOM_SIGNAL_SCANNER_ID, createdAt: '', updatedAt: '',
    };
    const output = await runCoreEodScannerBatch(apiWithCloses([99, 101]), {
      targets: [{ exchange: 'NSE', symbol: 'X' }], scannerIds: [ACTIVE_CUSTOM_SIGNAL_SCANNER_ID],
      lookbackBars: 800, signalRules: [signal()], alertRules: [alert],
    });
    expect(output.alertTriggers).toHaveLength(1);
    const window = source('src/components/ScannerWindow.tsx');
    const alertScan = window.slice(window.indexOf('const handleRunAlertScan = async'), window.indexOf('const showDailyChartForResult'));
    expect(alertScan).toContain('signalRules: scanSignals.rules,');
  });
});

describe('S-05: closing the window does not stop or lose a scan', () => {
  it('keeps the window loaded while a scan runs and until it is opened again', () => {
    const root = source('src/RootApp.tsx');
    expect(root).toContain('state.scannerWindowOpen || state.scannerKeptLoaded');
    expect(root).toContain('{scannerLoaded ? (');
    const window = source('src/components/ScannerWindow.tsx');
    expect(window).toContain('setScannerKeptLoaded(true);');
    expect(window).toContain('if (original !== null && snapshot?.activeDatabasePath !== original) {');
    expect(window).toContain('if (!keepChoices) applyWorkspaceConfig(saved);');
  });
});

describe('N-07: alerts on any symbol do not repeat after 500 matches', () => {
  const rule: EodAlertRule = {
    id: 'any', enabled: true, locked: true, name: 'Any', scope: 'any-scanned-symbol', conditionType: 'price',
    frequency: 'once_per_symbol_date', priceField: 'close', operator: 'above', value: 100, createdAt: '', updatedAt: '',
  };
  const scan = (rules: EodAlertRule[], date: string) => {
    const triggers = Array.from({ length: 900 }, (_, index) => `S${index}`).flatMap((symbol) =>
      evaluatePriceEodAlertRules(rules, {
        exchange: 'NSE', symbol, bars: [{ symbol, date, open: 101, high: 101, low: 101, close: 101, volume: 1 }],
      }));
    // Saved and read again between scans, as the app does.
    const saved = normalizeEodAlertRules(JSON.parse(JSON.stringify(applyEodAlertTriggersToRules(rules, triggers))));
    return { count: triggers.length, rules: saved };
  };

  it('gives 900, 0 and 0 alerts for the same day, and on the day after', () => {
    let state = scan([rule], '2026-12-21');
    const counts = [state.count];
    for (const date of ['2026-12-21', '2026-12-21', '2026-12-22', '2026-12-22', '2026-12-21']) {
      state = scan(state.rules, date);
      counts.push(state.count);
    }
    expect(counts).toEqual([900, 0, 0, 900, 0, 0]);
  });

  it('does not repeat a scan of an older date, and still limits what is kept', () => {
    let state = scan([rule], '2026-12-22');
    state = scan(state.rules, '2026-12-21');
    state = scan(state.rules, '2026-11-02');
    expect(scan(state.rules, '2026-11-02').count).toBe(0);
    state = scan(state.rules, '2026-12-23');
    state = scan(state.rules, '2026-12-24');
    expect(state.rules[0]!.triggeredKeys).toHaveLength(900 + 900 + 500);
  });
});

it('N-18: "once" on any symbol says that it reports every match of one scan', () => {
  expect(formatAlertFrequency('once')).toBe('Once');
  expect(formatAlertFrequency('once', 'current-chart')).toBe('Once');
  expect(formatAlertFrequency('once', 'any-scanned-symbol')).toBe('One scan, all its matches');
});

describe('N-23: custom signal rules are there after a restart', () => {
  beforeEach(() => {
    platform.failWrites = false;
    platform.saved = { pluginConfigurations: { 'eod.ui': { uiDensity: 'compact' } }, eodAlertRules: [], eodAlertHistory: [] };
    useUiStore.setState({ signalRules: [] });
    resetSignalRulesForTests();
  });

  it('saves the rules beside other settings and restores them', async () => {
    const rules = [signal({ color: '#22c55e', shape: 'arrow_up', position: 'below_bar', text: 'BUY' }), signal({ id: 'r2', enabled: false })];
    await saveSignalRules(rules);
    expect(platform.saved.pluginConfigurations).toMatchObject({ 'eod.ui': { uiDensity: 'compact' } });
    useUiStore.setState({ signalRules: [] });
    resetSignalRulesForTests();
    await restoreSignalRules();
    expect(useUiStore.getState().signalRules).toEqual(rules);
  });

  it('keeps an empty list empty, and keeps rules saved before the startup read ends', async () => {
    await saveSignalRules([signal()]);
    await saveSignalRules([]);
    resetSignalRulesForTests();
    await restoreSignalRules();
    expect(useUiStore.getState().signalRules).toEqual([]);

    await saveSignalRules([signal()]);
    resetSignalRulesForTests();
    const restoring = restoreSignalRules();
    const saving = saveSignalRules([signal({ id: 'new' })]);
    await Promise.all([restoring, saving]);
    expect(useUiStore.getState().signalRules.map((rule) => rule.id)).toEqual(['new']);
  });

  it('still uses the rules when they cannot be saved, and reports it', async () => {
    platform.failWrites = true;
    await expect(saveSignalRules([signal()])).rejects.toThrow('disk is full');
    expect(useUiStore.getState().signalRules).toHaveLength(1);
  });

  it('drops damaged rules instead of guessing', () => {
    expect(normalizeSignalRules([
      signal(), signal(), null, signal({ id: 'x', conditionType: 'nope' as never }),
      signal({ id: 'y', seriesA: { staticValue: 'a' as never } }), signal({ id: 'z', shape: 'star' as never }),
    ])).toEqual([signal(), signal({ id: 'z' })]);
    expect(normalizeSignalRules({})).toEqual([]);
  });
});
