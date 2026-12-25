import { afterEach, describe, expect, it, vi } from 'vitest';

// Scanner part 7b: the renderer side of the intraday scan and the live scan.

const mock = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(), unlisten: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mock.listen }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); vi.resetModules(); });

async function api() {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  return (await import('../tauriDesktop')).getTauriDesktopApi()!;
}

const RULES = {
  version: 1 as const,
  timeFrame: '5m' as const,
  rules: ['intraday_vwap_cross_up'],
  openingRangeMinutes: 15,
  volumeFactorPercent: 200,
  volumeAverageBars: 10,
};

describe('the intraday scan bridge', () => {
  it('sends the exact command names, and only the fields of the contract', async () => {
    mock.invoke.mockResolvedValue({ stopped: true });
    const desktop = await api();
    await desktop.runIntradayScan({ ...RULES, extra: 1 } as never);
    await desktop.runIntradayScan({
      ...RULES, withinBars: 3, targets: [{ exchange: 'X', symbol: 'ABC', name: 'not part of it' } as never],
    });
    await desktop.cancelIntradayScan();
    await desktop.startLiveScan({ ...RULES, withinBars: 3, targets: [{ exchange: 'X', symbol: 'ABC' }] });
    await desktop.stopLiveScan();
    // JSON is what the backend gets: a field that is left out must not be there.
    expect(JSON.parse(JSON.stringify(mock.invoke.mock.calls))).toEqual([
      ['run_intraday_scan', { input: RULES }],
      ['run_intraday_scan', { input: { ...RULES, targets: [{ exchange: 'X', symbol: 'ABC' }], withinBars: 3 } }],
      ['cancel_intraday_scan'],
      ['start_live_scan', { input: RULES }],
      ['stop_live_scan'],
    ].map((call) => (call.length === 1 ? [call[0], null] : call)));
  });

  it('sends own rules when there are some, with both kinds of scan', async () => {
    mock.invoke.mockResolvedValue({ stopped: true });
    const desktop = await api();
    const own = {
      id: 'own:a', label: 'Mine', conditionType: 'crosses_above' as const,
      seriesA: { kind: 'ema' as const, period: 9, source: 'close' as const }, seriesB: { kind: 'constant' as const, value: 60 },
    };
    const rules = { ...RULES, rules: ['own:a'], ownRules: [{ ...own, enabled: true }] };
    await desktop.runIntradayScan(rules);
    await desktop.startLiveScan(rules);
    await desktop.startLiveScan({ ...RULES, ownRules: [] });
    expect(mock.invoke.mock.calls.map((call) => call[1])).toEqual([
      { input: { ...RULES, rules: ['own:a'], ownRules: [own] } },
      { input: { ...RULES, rules: ['own:a'], ownRules: [own] } },
      { input: RULES },
    ]);
    expect(Object.keys(mock.invoke.mock.calls[2]![1].input)).not.toContain('ownRules');
  });

  it.each([
    ['onIntradayScanProgress', 'intraday-scan:progress'],
    ['onLiveScanUpdate', 'live-scan:update'],
    ['onLiveScanEnd', 'live-scan:end'],
  ] as const)('%s hears %s until it is told to stop', async (method, event) => {
    let emit!: (event: unknown) => void;
    mock.listen.mockImplementation(async (_name: string, callback: (event: unknown) => void) => {
      emit = callback;
      return mock.unlisten;
    });
    const desktop = await api();
    const heard = vi.fn();
    const stop = desktop[method](heard);
    await vi.waitFor(() => expect(emit).toBeTypeOf('function'));
    await Promise.resolve();
    expect(mock.listen.mock.calls.map((call) => call[0])).toEqual([event]);
    emit({ event, payload: { version: 1 } });
    expect(heard).toHaveBeenCalledExactlyOnceWith({ version: 1 });
    stop();
    await vi.waitFor(() => expect(mock.unlisten).toHaveBeenCalledOnce());
  });

  it('stops a listener that was still being set up', async () => {
    let ready!: (stop: () => void) => void;
    mock.listen.mockImplementation(() => new Promise((resolve) => { ready = resolve; }));
    const desktop = await api();
    const stop = desktop.onLiveScanUpdate(vi.fn());
    await vi.waitFor(() => expect(ready).toBeTypeOf('function'));
    stop();
    ready(mock.unlisten);
    await vi.waitFor(() => expect(mock.unlisten).toHaveBeenCalledOnce());
  });
});
