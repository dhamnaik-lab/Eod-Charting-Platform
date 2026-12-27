import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newStrategy, type BacktestStrategy } from '@/features/backtester/strategyRequest';
import { deleteStrategy, readStrategies, saveStrategy } from '@/features/backtester/strategyStore';

// What `saved` holds is what a restart of the application finds again.
const profile = vi.hoisted(() => ({ saved: {} as Record<string, unknown> }));
vi.mock('@/platform', async (importOriginal) => {
  const api = {
    getAppProfileSettings: async () => structuredClone(profile.saved),
    saveAppProfileSettings: async (next: Record<string, unknown>) => { profile.saved = JSON.parse(JSON.stringify(next)); },
  };
  return { ...await importOriginal<object>(), getDesktopApi: () => api, requireDesktopApi: () => api };
});

const rule = { id: 'own:r1', label: 'EMA up', conditionType: 'crosses_above' as const, seriesA: { kind: 'ema' as const, period: 9, source: 'close' as const }, seriesB: { kind: 'constant' as const, value: 100 } };
const strategy = (id: string, patch: Partial<BacktestStrategy> = {}): BacktestStrategy =>
  ({ ...newStrategy(id), name: `Strategy ${id}`, entry: { kind: 'signalRule', ruleId: 'own:r1', rule }, ...patch });
const bag = () => (profile.saved.pluginConfigurations as Record<string, unknown>)['eod.backtester'];

beforeEach(() => {
  profile.saved = { pluginConfigurations: { 'eod.ui': { uiDensity: 'compact' } } };
});

describe('the saved strategies', () => {
  it('survive a restart, in the form of the plan and beside the other settings', async () => {
    const first = strategy('a', { stopLossPct: 5, exit: { kind: 'formula', formula: 'OUT = close < 5', condition: 'OUT' } });
    const second = strategy('b', { maxHoldingBars: 20 });
    await saveStrategy(first);
    expect(await saveStrategy(second)).toEqual([first, second]);
    expect(profile.saved.pluginConfigurations).toEqual({ 'eod.ui': { uiDensity: 'compact' }, 'eod.backtester': { version: 1, strategies: [first, second] } });
    expect(await readStrategies()).toEqual([first, second]);
  });

  it('are changed in their place, and deleted', async () => {
    await saveStrategy(strategy('a'));
    await saveStrategy(strategy('b'));
    const renamed = strategy('a', { name: 'New name' });
    expect(await saveStrategy({ ...renamed, name: '  New name ' })).toEqual([renamed, strategy('b')]);
    expect(await deleteStrategy('a')).toEqual([strategy('b')]);
    expect(await readStrategies()).toEqual([strategy('b')]);
  });

  it('need a name of their own, and numbers', async () => {
    await saveStrategy(strategy('a'));
    await expect(saveStrategy(strategy('b', { name: ' ' }))).rejects.toThrow('Give the strategy a name.');
    await expect(saveStrategy(strategy('b', { name: 'Strategy a' }))).rejects.toThrow('There is already a strategy named "Strategy a".');
    await expect(saveStrategy(strategy('b', { stopLossPct: Number.NaN }))).rejects.toThrow('not a number');
    expect(await readStrategies()).toEqual([strategy('a')]);
  });

  it('saves and reloads a pattern entry strategy (phase B4) and defaults missing includeDividends to false (phase B9)', async () => {
    const pat = strategy('p', { entry: { kind: 'pattern', id: 'chart_double_bottom' }, includeDividends: true });
    await saveStrategy(pat);
    expect(await readStrategies()).toEqual([pat]);
    // Older saved strategy without includeDividends reloads with includeDividends = false.
    const legacy = { ...strategy('old') } as Record<string, unknown>;
    delete legacy.includeDividends;
    profile.saved.pluginConfigurations = { 'eod.backtester': { version: 1, strategies: [legacy] } };
    expect(await readStrategies()).toEqual([strategy('old', { includeDividends: false })]);
  });

  it('leave a damaged one out, and do not lose it when another is saved', async () => {
    const damaged = [null, { id: 'x' }, { ...strategy('y'), entry: { kind: 'script', text: 'buy()' } }, { ...strategy('w'), stopLossPct: '5' },
      { ...strategy('v'), entry: { kind: 'signalRule', ruleId: 'own:r1', rule: { ...rule, seriesA: { kind: 'macd' } } } }];
    profile.saved.pluginConfigurations = { 'eod.backtester': { version: 1, strategies: [...damaged, strategy('a')] } };
    expect(await readStrategies()).toEqual([strategy('a')]);
    await saveStrategy(strategy('b'));
    expect(bag()).toEqual({ version: 1, strategies: [...damaged, strategy('a'), strategy('b')] });
  });

  it('of a newer version are not touched', async () => {
    profile.saved.pluginConfigurations = { 'eod.backtester': { version: 2, strategies: { other: true } } };
    await expect(readStrategies()).rejects.toThrow('newer version');
    await expect(saveStrategy(strategy('a'))).rejects.toThrow('newer version');
    expect(bag()).toEqual({ version: 2, strategies: { other: true } });
  });
});
