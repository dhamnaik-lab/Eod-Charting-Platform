import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartDrawing } from '@/engine/types';
import type { EodDataResult, EodRow } from '@/platform';
import {
  createDrawingAlertRule,
  evaluateDrawingEodAlertRules,
  getDrawingAlertLineValue,
  type EodAlertRule,
} from '@/features/alerts/eodAlerts';
import {
  describeUncheckedAlert,
  findRulesOnUnreadSymbols,
  formatAlertScanCoverage,
  mergeAlertScanOutputs,
  noteAlertsOnUnreadSymbols,
  planAlertScan,
} from '@/features/alerts/alertScanPlan';
import { checkLineAlertsBeyondLookback, LINE_ALERT_HISTORY_BARS } from '@/features/alerts/lineAlertHistory';
import { runCoreEodScannerBatch } from '@/features/scanner/scannerRunner';
import { updateAppSettings, type AppSettings } from '@/features/app/appSettingsService';
import { mergeSettingsDraft } from '@/features/app/settingsDraftMerge';

// SCN-1: scanner audit findings N-01 (line alerts), N-02 (settings overwritten by an open
// window), N-03 (alerts outside the chosen symbols) and the text of N-04.

const platform = vi.hoisted(() => ({ saved: {} as Record<string, unknown>, writes: 0 }));
vi.mock('@/platform', () => {
  const api = {
    getAppProfileSettings: async () => structuredClone(platform.saved),
    saveAppProfileSettings: async (next: Record<string, unknown>) => {
      platform.writes += 1;
      platform.saved = structuredClone(next);
    },
  };
  return { getDesktopApi: () => api, requireDesktopApi: () => api };
});

const DAY = 86_400_000;
const dateOf = (index: number) => new Date(Date.UTC(2020, 0, 1) + index * DAY).toISOString().slice(0, 10);
const row = (index: number, close: number): EodRow =>
  ({ date: dateOf(index), open: close, high: close + 1, low: close - 1, close, volume: 1000 }) as EodRow;

function apiFor(bySymbol: Record<string, EodRow[] | Error>) {
  const getEodData = vi.fn(async (request: { symbol: string; exchange: string; to?: string }) => {
    const rows = bySymbol[request.symbol];
    if (!rows || rows instanceof Error) throw rows ?? new Error('no such symbol');
    const bars = request.to ? rows.filter((bar) => bar.date <= request.to!) : rows;
    return {
      requestedSymbol: request.symbol, requestedExchange: request.exchange, adjusted: false,
      includeDividendAdjustments: false, includeRightsAdjustments: false, instrument: null, bars, events: [],
    } as EodDataResult;
  });
  return { getEodData };
}

function lineRule(patch: Partial<EodAlertRule> = {}): EodAlertRule {
  return {
    id: 'line', enabled: true, locked: true, name: 'NSE:OLDLINE Trendline cross', scope: 'current-chart',
    conditionType: 'drawing', frequency: 'once_per_symbol_date', exchange: 'NSE', symbol: 'OLDLINE',
    drawingId: 'd1', drawingKind: 'trendline', drawingOperator: 'crosses', drawingStatus: 'linked',
    drawingStartIndex: 500, drawingStartDate: dateOf(500), drawingStartPrice: 100,
    drawingEndIndex: 1400, drawingEndDate: dateOf(1400), drawingEndPrice: 190,
    createdAt: '2026-12-22T00:00:00.000Z', updatedAt: '2026-12-22T00:00:00.000Z', ...patch,
  };
}

// 1,600 bars that close at 200 until the last one closes at 211. The line is 209.8 on the bar
// before last and 209.9 on the last one, so it is crossed exactly once, on the last bar.
const oldLineRows = Array.from({ length: 1600 }, (_, index) => row(index, index === 1599 ? 211 : 200));
const bars = (rows: EodRow[]) => rows.map((item) => ({ ...item, symbol: 'OLDLINE' }));
const target = { exchange: 'NSE', symbol: 'OLDLINE' };

describe('N-01: a sloped line keeps its place whatever the look-back', () => {
  it('reads the line at 209.90 on the full history and gives no value on the last 800 bars', () => {
    expect(getDrawingAlertLineValue(lineRule(), bars(oldLineRows), 1599)).toBeCloseTo(209.9, 9);
    const slice = bars(oldLineRows.slice(-800));
    expect(getDrawingAlertLineValue(lineRule(), slice, 799)).toBeNull();
    expect(evaluateDrawingEodAlertRules([lineRule()], { ...target, bars: slice })).toEqual([]);
  });

  it('checks the line on older bars once, on the same prices, date and database', async () => {
    const api = apiFor({ OLDLINE: oldLineRows });
    const output = await checkLineAlertsBeyondLookback(api, {
      targets: [target], alertRules: [lineRule()], lookbackBars: 800, toDate: dateOf(1599),
      priceBasis: 'adjusted', includeDividendAdjustments: false, includeRightsAdjustments: true, databasePath: 'db',
    });
    expect(output.notChecked).toEqual([]);
    expect(output.alertTriggers).toHaveLength(1);
    expect(output.alertTriggers[0]).toMatchObject({ ruleId: 'line', date: dateOf(1599), triggerValue: 211 });
    expect(api.getEodData).toHaveBeenCalledTimes(1);
    expect(api.getEodData).toHaveBeenCalledWith({
      symbol: 'OLDLINE', exchange: 'NSE', to: dateOf(1599), databasePath: 'db', adjusted: true,
      includeDividendAdjustments: false, includeRightsAdjustments: true,
    });
  });

  it('also covers a line with one end inside the look-back, and leaves lines inside it to the scan', async () => {
    const both = lineRule({ id: 'inside', drawingStartDate: dateOf(900), drawingStartPrice: 140, drawingStartIndex: 900 });
    const output = await checkLineAlertsBeyondLookback(apiFor({ OLDLINE: oldLineRows }), {
      targets: [target], alertRules: [lineRule(), both], lookbackBars: 800,
    });
    expect(output.alertTriggers.map((trigger) => trigger.ruleId)).toEqual(['line']);
    // The scan itself reports the other one, so the two together give each alert once.
    const scan = await runCoreEodScannerBatch(apiFor({ OLDLINE: oldLineRows }), {
      targets: [target], scannerIds: [], lookbackBars: 800, alertRules: [lineRule(), both],
    });
    expect(scan.alertTriggers.map((trigger) => trigger.ruleId)).toEqual(['inside']);
  });

  it('says so when a line cannot be placed or its symbol cannot be read', async () => {
    const missing = lineRule({ drawingStartDate: '2020-01-01', drawingEndDate: '2019-06-03' });
    const placed = await checkLineAlertsBeyondLookback(apiFor({ OLDLINE: oldLineRows }), {
      targets: [target], alertRules: [missing], lookbackBars: 800,
    });
    expect(placed.alertTriggers).toEqual([]);
    expect(placed.notChecked[0]!.reason).toContain('the bar of 2019-06-03, which is not in the daily bars read');

    const long = Array.from({ length: LINE_ALERT_HISTORY_BARS + 1000 }, (_, index) => row(index, 200));
    const tooOld = await checkLineAlertsBeyondLookback(apiFor({ OLDLINE: long }), {
      targets: [target], alertRules: [lineRule()], lookbackBars: 800,
    });
    expect(tooOld.notChecked[0]!.reason).toContain(`${dateOf(1000)} to ${dateOf(5999)}`);

    const failed = await checkLineAlertsBeyondLookback(apiFor({ OLDLINE: new Error('file is locked') }), {
      targets: [target], alertRules: [lineRule()], lookbackBars: 800,
    });
    expect(failed.notChecked[0]!.reason).toBe('NSE:OLDLINE could not be read (file is locked)');
  });

  it('does not read anything for horizontal lines, old rules without dates or other symbols', async () => {
    const api = apiFor({ OLDLINE: oldLineRows });
    await checkLineAlertsBeyondLookback(api, {
      targets: [target], lookbackBars: 800,
      alertRules: [
        lineRule({ drawingKind: 'hline', drawingPrice: 205 }),
        lineRule({ drawingStartDate: null, drawingEndDate: null }),
        lineRule({ symbol: 'OTHER' }),
        lineRule({ enabled: false }),
      ],
    });
    expect(api.getEodData).not.toHaveBeenCalled();
  });

  it('saves the point on the last bar for an end drawn past it, on the same line', () => {
    const drawing = {
      id: 'd1', kind: 'trendline', startIndex: 500, startPrice: 100, endIndex: 1700, endPrice: 220,
    } as unknown as ChartDrawing;
    const rule = createDrawingAlertRule(target, drawing, bars(oldLineRows))!;
    expect(rule).toMatchObject({ drawingStartDate: dateOf(500), drawingEndDate: dateOf(1599), drawingEndIndex: 1599 });
    expect(rule.drawingEndPrice).toBeCloseTo(209.9, 9);
    expect(getDrawingAlertLineValue(rule, bars(oldLineRows), 1599)).toBeCloseTo(209.9, 9);
  });

  it.each([[1605, 200, 1615, 210], [1615, 210, 1605, 200]])('gives a line that lies wholly past the last bar the same value with fewer bars (%d to %d)', (startIndex, startPrice, endIndex, endPrice) => {
    const drawing = { id: 'd1', kind: 'trendline', startIndex, startPrice, endIndex, endPrice } as unknown as ChartDrawing;
    const rule = createDrawingAlertRule(target, drawing, bars(oldLineRows))!;
    expect(rule.drawingStartDate).toBe(dateOf(1599));
    expect(getDrawingAlertLineValue(rule, bars(oldLineRows), 1599)).toBeCloseTo(194, 9);
    expect(getDrawingAlertLineValue(rule, bars(oldLineRows).slice(-500), 499)).toBeCloseTo(194, 9);
  });
});

describe('N-03: an alert is checked on its own symbol, whatever is chosen in the window', () => {
  const price = (id: string, patch: Partial<EodAlertRule>): EodAlertRule =>
    lineRule({ id, name: id, conditionType: 'price', priceField: 'close', operator: 'above', value: 150, drawingKind: undefined, ...patch });
  const A = { exchange: 'NSE', symbol: 'AAA' };

  it('checks B while the chart shows A, and never fires an any-symbol rule for B', async () => {
    const rules = [
      price('own-b', { symbol: 'BBB' }),
      price('own-a', { symbol: 'aaa', exchange: 'nse' }),
      price('any', { scope: 'any-scanned-symbol', exchange: '', symbol: '' }),
      price('stage', { conditionType: 'pattern_stage', scope: 'any-scanned-symbol' }),
      price('no-symbol', { symbol: '' }),
    ];
    const plan = planAlertScan(rules, [A]);
    expect(plan.universe!.targets).toEqual([A]);
    expect(plan.universe!.rules.map((rule) => rule.id)).toEqual(['any', 'own-a']);
    expect(plan.ownSymbols!.targets).toEqual([{ exchange: 'NSE', symbol: 'BBB' }]);
    expect(plan.notChecked.map(({ rule }) => rule.id)).toEqual(['stage', 'no-symbol']);

    const api = apiFor({ AAA: [row(0, 200), row(1, 200)], BBB: [row(0, 200), row(1, 200)] });
    const outputs = [];
    for (const pass of [plan.universe!, plan.ownSymbols!]) {
      outputs.push(await runCoreEodScannerBatch(api, {
        targets: pass.targets, scannerIds: [], lookbackBars: 800, alertRules: pass.rules,
      }));
    }
    const merged = mergeAlertScanOutputs(outputs);
    expect(merged.alertTriggers.map((trigger) => `${trigger.ruleId}:${trigger.symbol}`).sort())
      .toEqual(['any:AAA', 'own-a:AAA', 'own-b:BBB']);
    expect(merged.scannedSymbols).toBe(2);
    expect(formatAlertScanCoverage({
      enabledRuleCount: 5, notCheckedRuleIds: new Set(['stage', 'no-symbol']), ownSymbolCount: 1,
    })).toBe('Checked 3 of 5 enabled alerts, including 1 symbol with its own alerts. 2 not checked: see the data warnings.');
  });

  it('lists an alert whose symbol could not be read, and still reports the others', async () => {
    const rules = [price('own-a', { symbol: 'AAA' }), price('own-b', { symbol: 'BBB' }), price('own-c', { symbol: 'CCC' })];
    const api = apiFor({ AAA: [row(0, 200), row(1, 200)], BBB: new Error('file is locked'), CCC: [row(0, 200)] });
    const pass = planAlertScan(rules, []).ownSymbols!;
    const output = await runCoreEodScannerBatch(api, {
      targets: pass.targets, scannerIds: [], lookbackBars: 800, alertRules: pass.rules,
    });
    expect(output.alertTriggers.map((trigger) => trigger.ruleId)).toEqual(['own-a']);
    expect(findRulesOnUnreadSymbols(rules, output.unreadTargets).map(({ rule, reason }) => describeUncheckedAlert(rule, reason))).toEqual([
      'Alert "own-b" was not checked: NSE:BBB was not read (file is locked).',
      'Alert "own-c" was not checked: NSE:CCC was not read (fewer than 2 completed bars).',
    ]);
  });

  it('says on the line of an unread symbol that alerts for any scanned symbol were not checked on it', () => {
    const errors = ['NSE:BBB: file is locked', 'NSE:CCC has fewer than 2 completed bars.', 'NSE:DDD: damaged.', 'Something else'];
    const unread = [
      { exchange: 'NSE', symbol: 'BBB', reason: 'file is locked' },
      { exchange: 'NSE', symbol: 'CCC', reason: 'fewer than 2 completed bars' },
      { exchange: 'NSE', symbol: 'DDD', reason: 'NSE:DDD: damaged.' },
    ];
    const note = 'Your alerts for any scanned symbol were not checked on it.';
    const any = price('any', { scope: 'any-scanned-symbol' });
    expect(noteAlertsOnUnreadSymbols(errors, [any], unread)).toEqual([
      `NSE:BBB: file is locked. ${note}`, errors[1], `NSE:DDD: damaged. ${note}`, errors[3],
    ]);
    for (const rules of [[], [price('own', { symbol: 'BBB' })], [{ ...any, enabled: false }]]) {
      expect(noteAlertsOnUnreadSymbols(errors, rules, unread)).toEqual(errors);
    }
  });

  it('keeps the symbols with calculated prices of both passes', () => {
    const pass = (symbol: string) => ({
      results: [], alertTriggers: [], errors: [], scannedSymbols: 1, cancelled: false,
      calculatedTargets: [{ exchange: 'NSE', symbol }],
    });
    expect(mergeAlertScanOutputs([pass('AAA'), pass('BBB')]).calculatedTargets).toEqual([
      { exchange: 'NSE', symbol: 'AAA' }, { exchange: 'NSE', symbol: 'BBB' },
    ]);
  });

  it('reads only the symbols that have alerts when no rule is for any symbol', () => {
    const plan = planAlertScan([price('own-b', { symbol: 'BBB' }), price('own-a', { symbol: 'AAA' })], [A, { exchange: 'NSE', symbol: 'CCC' }]);
    expect(plan.universe).toBeNull();
    expect(plan.ownSymbols!.targets.map((item) => item.symbol)).toEqual(['BBB', 'AAA']);
  });

  it('still checks own symbols when the chosen universe is empty, and names the rules it could not', () => {
    const plan = planAlertScan([price('own-b', { symbol: 'BBB' }), price('any', { scope: 'any-scanned-symbol' })], []);
    expect(plan.universe).toBeNull();
    expect(plan.ownSymbols!.targets).toHaveLength(1);
    expect(plan.notChecked).toMatchObject([{ rule: { id: 'any' }, reason: 'no symbols are chosen for the scan' }]);
  });

  it('keeps a TypeScript fallback visible and adds native counts', () => {
    const native = (failed: number) => ({
      backend: 'native' as const, results: [], alertTriggers: [], errors: [], scannedSymbols: 2, cancelled: false,
      nativeCounts: { targets: 2, matched: 0, noMatch: 2 - failed, skipped: 0, failed },
    });
    expect(mergeAlertScanOutputs([native(0), native(1)])).toMatchObject({
      backend: 'native', scannedSymbols: 4, nativeCounts: { targets: 4, noMatch: 3, failed: 1 },
    });
    const fallback = { ...native(0), backend: 'typescript-fallback' as const, fallbackReason: 'why' };
    expect(mergeAlertScanOutputs([native(0), fallback])).toMatchObject({ backend: 'typescript-fallback', fallbackReason: 'why' });
  });
});

describe('N-02: a window that stays open does not undo what was saved meanwhile', () => {
  const ruleA = lineRule({ id: 'a', name: 'A' });
  const ruleB = lineRule({ id: 'b', name: 'B' });

  beforeEach(() => {
    platform.writes = 0;
    platform.saved = { theme: 'dark', eodAlertRules: [ruleA], eodAlertHistory: [], pluginEnabled: {}, pluginConfigurations: {} };
  });

  it('keeps an alert added and a trigger recorded while Alert Manager was open', async () => {
    platform.saved = {
      ...platform.saved,
      eodAlertRules: [{ ...ruleA, lastTriggeredAt: '2026-12-22T10:00:00.000Z', triggeredKeys: ['k'] }, ruleB],
      eodAlertHistory: [{ id: 'h', ruleId: 'a', ruleName: 'A', exchange: 'NSE', symbol: 'X', date: '2026-12-22', condition: '', message: '', triggeredAt: '2026-12-22', scannedAt: '2026-12-22' }],
    };
    const saved = await updateAppSettings((latest) => ({
      ...latest,
      eodAlertRules: latest.eodAlertRules.map((rule) => (rule.id === 'a' ? { ...rule, enabled: false } : rule)),
    }));
    expect(saved.eodAlertRules).toMatchObject([
      { id: 'a', enabled: false, lastTriggeredAt: '2026-12-22T10:00:00.000Z', triggeredKeys: ['k'] },
      { id: 'b', enabled: true },
    ]);
    expect((platform.saved.eodAlertHistory as unknown[])).toHaveLength(1);
  });

  it('applies updates one at a time and goes on after one fails', async () => {
    const add = (rule: EodAlertRule) => updateAppSettings((latest) => ({ ...latest, eodAlertRules: [...latest.eodAlertRules, rule] }));
    const failing = updateAppSettings(() => { throw new Error('bad change'); });
    const all = Promise.all([add(ruleB), add(lineRule({ id: 'c', name: 'C' }))]);
    await expect(failing).rejects.toThrow('bad change');
    await all;
    expect((platform.saved.eodAlertRules as EodAlertRule[]).map((rule) => rule.id)).toEqual(['a', 'b', 'c']);
  });

  it('writes only what the Settings dialog changed', () => {
    const base = {
      theme: 'dark', gridColor: '#111111', candleUpColor: '#00ff00', eodAlertRules: [ruleA], eodAlertHistory: [],
      scannerWorkspace: { name: 'old' }, pluginEnabled: { p1: true, p2: true },
      pluginConfigurations: { 'eod.ui': { uiDensity: 'compact', other: 1 }, gone: { x: 1 } },
    } as unknown as AppSettings;
    const draft = {
      ...base, gridColor: '#222222', pluginEnabled: { p1: false, p2: true },
      pluginConfigurations: { 'eod.ui': { uiDensity: 'comfortable', other: 1 } },
    } as unknown as AppSettings;
    const latest = {
      ...base, theme: 'light', eodAlertRules: [ruleA, ruleB], scannerWorkspace: { name: 'new' },
      pluginEnabled: { p1: true, p2: false },
      pluginConfigurations: { 'eod.ui': { uiDensity: 'compact', other: 2, sets: ['x'] }, gone: { x: 1 }, added: { y: 1 } },
    } as unknown as AppSettings;
    expect(mergeSettingsDraft(base, draft, latest)).toEqual({
      ...latest, gridColor: '#222222', pluginEnabled: { p1: false, p2: false },
      pluginConfigurations: { 'eod.ui': { uiDensity: 'comfortable', other: 2, sets: ['x'] }, added: { y: 1 } },
    });
    expect(mergeSettingsDraft(base, base, latest)).toEqual(latest);
  });

  it('no window that stays open writes back a whole settings copy', () => {
    for (const file of ['AlertManagerWindow', 'ChartSettingsDialog', 'SettingsDialog']) {
      const source = readFileSync(resolve(process.cwd(), `src/components/${file}.tsx`), 'utf8');
      expect(source).not.toContain('writeAppSettings');
    }
  });
});

it('N-04: the pattern stage help says which stages need a historical search', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/components/ScannerWindow.tsx'), 'utf8');
  expect(source).toContain('Retest, Target Reached and Failed need Search Mode “Historical matches” on the Run tab');
});
