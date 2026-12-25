import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntradayScanMatch, LiveScanUpdate, Watchlist } from '@/platform';

// Scanner phase 8: alerts from the live scan are told, saved and not given again, with a
// profile file that is only a value in memory here.

const platform = vi.hoisted(() => ({
  saved: {} as Record<string, unknown>, writes: 0, readError: '', writeError: '',
  /** Holds a write back until it is let go. */
  hold: null as null | ((next: Record<string, unknown>) => Promise<void> | undefined),
}));
vi.mock('@/platform', () => {
  const api = {
    getAppProfileSettings: async () => {
      if (platform.readError) throw new Error(platform.readError);
      return structuredClone(platform.saved);
    },
    saveAppProfileSettings: async (next: Record<string, unknown>) => {
      if (platform.writeError) throw new Error(platform.writeError);
      await platform.hold?.(next);
      platform.writes += 1;
      platform.saved = JSON.parse(JSON.stringify(next));
    },
  };
  return { getDesktopApi: () => api, requireDesktopApi: () => api };
});

const MINUTE = 60_000_000;
const CONFIG = 'eod.intradayAlerts';

function match(symbol: string, bar: number, part: Partial<IntradayScanMatch> = {}): IntradayScanMatch {
  return {
    exchange: 'X', symbol, ruleId: 'intraday_opening_range_high', direction: 'bullish', timeFrame: '5m',
    barStartUs: bar * 5 * MINUTE, barEndUs: (bar + 1) * 5 * MINUTE, close: 1, volume: 1, level: 1, volumeRatio: null,
    fromTicks: true, spikeFiltered: false, ...part,
  };
}

function update(pass: number, part: Partial<LiveScanUpdate> = {}): LiveScanUpdate {
  return {
    version: 1, pass, first: pass === 1, last: false, saves: pass, timeFrame: '5m',
    exchanges: [{ exchange: 'X', tradingDay: '2026-10-01', lastBarEndUs: 0 }], added: [], withdrawn: [], standing: 0,
    targets: 2, scanned: 2, skipped: [], notEvaluated: [], failed: [], elapsedMs: 1, ...part,
  };
}

/** The app from its start: the modules are new, and only the profile file is left of the time before. */
async function startApp() {
  vi.resetModules();
  const store = await import('@/features/alerts/intradayAlertStore');
  const settingsService = await import('@/features/app/appSettingsService');
  const listeners: Array<(value: LiveScanUpdate) => void> = [];
  const open = { databasePath: 'E:\\db' as string | null, watchlists: [] as Watchlist[] };
  const connections = {
    api: { onLiveScanUpdate: vi.fn((callback: (value: LiveScanUpdate) => void) => {
      listeners.push(callback);
      return () => undefined;
    }) },
    addToast: vi.fn(),
    watchlists: () => open,
    marketOffsetOf: () => 0,
    playSound: vi.fn(),
  };
  store.connectIntradayAlerts(connections);
  /** Waits until everything that was started is done. */
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await settingsService.updateAppSettings((latest) => latest);
  };
  const tell = async (value: LiveScanUpdate) => {
    listeners.forEach((listener) => listener(value));
    await settle();
  };
  return { store, settingsService, connections, open, tell, settle, toasts: connections.addToast.mock.calls, state: store.useIntradayAlertStore.getState };
}

const symbols = (alerts: readonly { symbol: string }[]) => alerts.map((alert) => alert.symbol);
const savedBag = () => (platform.saved.pluginConfigurations as Record<string, { history: { symbol: string }[] }>)[CONFIG]!;

beforeEach(() => {
  platform.saved = {
    defaultExchange: 'X',
    eodAlertRules: [],
    eodAlertHistory: [],
    pluginConfigurations: {
      'eod.alerts': { checkedThrough: { r1: '2026-09-30' } },
      [CONFIG]: { settings: { enabled: true, sound: true }, history: [] },
    },
  };
  Object.assign(platform, { writes: 0, readError: '', writeError: '', hold: null });
});

describe('alerts of an own signal rule', () => {
  it('stay chosen over a restart, and keep their name', async () => {
    const own = (bar: number) => match('A', bar, { ruleId: 'own:a', ruleLabel: 'My cross' });
    const first = await startApp();
    await first.store.loadIntradayAlerts();
    await first.store.changeIntradayAlertSettings({ rules: ['own:a'] });
    const app = await startApp();
    await app.tell(update(1));
    await app.tell(update(2, { added: [own(2), match('B', 2)] }));
    expect(app.state().settings.rules).toEqual(['own:a']);
    expect(app.toasts).toHaveLength(1);
    expect(app.toasts[0]![0]).toContain('X:A My cross.');
    expect(savedBag().history).toEqual([expect.objectContaining({ ruleId: 'own:a', ruleLabel: 'My cross' })]);
    const later = await startApp();
    await later.store.loadIntradayAlerts();
    expect(later.state().history).toEqual([expect.objectContaining({ ruleLabel: 'My cross' })]);
  });
});

describe('alerts from the live scan', () => {
  it('are given once, kept over a restart and not given again', async () => {
    const app = await startApp();
    await app.tell(update(1, { added: [match('OLD', 1)] }));
    expect(app.toasts).toEqual([]);
    expect(platform.writes).toBe(0);
    await app.tell(update(2, { added: [match('A', 2)] }));
    expect(app.toasts).toHaveLength(1);
    expect(app.toasts[0]).toEqual([
      expect.stringContaining('X:A Opening range high.'), 'info', 'Intraday alert',
      { action: { label: 'Show alerts', commandId: 'menu:openIntradayAlerts' } },
    ]);
    expect(app.connections.playSound).toHaveBeenCalledOnce();
    // A pass without news neither tells nor saves.
    await app.tell(update(3));
    expect([app.toasts.length, platform.writes]).toEqual([1, 1]);

    // The app is started again, and the same day is replayed from its beginning.
    const again = await startApp();
    await again.store.loadIntradayAlerts();
    expect(symbols(again.state().history)).toEqual(['A']);
    await again.tell(update(1));
    await again.tell(update(2, { added: [match('A', 2), match('B', 2)] }));
    expect(again.toasts).toHaveLength(1);
    expect(again.toasts[0]![0]).toContain('X:B');
    expect(symbols(savedBag().history)).toEqual(['B', 'A']);
  });

  it('come as one message for a pass, and all of them are kept', async () => {
    const app = await startApp();
    await app.tell(update(1));
    await app.tell(update(2, { added: Array.from({ length: 300 }, (_, index) => match(`S${index}`, 2)) }));
    expect(app.toasts).toHaveLength(1);
    expect(app.toasts[0]![0]).toBe('300 alerts: X:S0, X:S1, X:S2 and 297 more symbols.');
    expect(app.connections.playSound).toHaveBeenCalledOnce();
    expect(savedBag().history).toHaveLength(300);
    expect(platform.writes).toBe(1);
  });

  it('do not come while they are switched off, and start with the next pass', async () => {
    (platform.saved.pluginConfigurations as Record<string, unknown>)[CONFIG] = undefined;
    const app = await startApp();
    await app.tell(update(1));
    await app.tell(update(2, { added: [match('A', 2)] }));
    expect([app.toasts.length, platform.writes, app.state().history.length]).toEqual([0, 0, 0]);
    await app.store.changeIntradayAlertSettings({ enabled: true });
    await app.tell(update(3, { added: [match('B', 3)] }));
    expect(symbols(app.state().history)).toEqual(['B']);
    // Sound is a switch of its own.
    expect(app.connections.playSound).not.toHaveBeenCalled();
  });

  it('are marked when they are withdrawn, without a message', async () => {
    const app = await startApp();
    await app.tell(update(1));
    await app.tell(update(2, { added: [match('A', 2)] }));
    await app.tell(update(3, { withdrawn: [match('A', 2)] }));
    expect(savedBag().history).toEqual([expect.objectContaining({ symbol: 'A', withdrawn: true })]);
    await app.tell(update(4, { added: [match('A', 2)] }));
    expect(savedBag().history[0]).not.toHaveProperty('withdrawn');
    expect(app.toasts).toHaveLength(1);
  });

  it('are given again after the history was cleared', async () => {
    const app = await startApp();
    await app.tell(update(1));
    await app.tell(update(2, { added: [match('A', 2)] }));
    await app.store.clearIntradayAlerts();
    expect(savedBag().history).toEqual([]);
    await app.tell(update(1));
    await app.tell(update(2, { added: [match('A', 2)] }));
    expect(app.toasts).toHaveLength(2);
  });

  it('are heard only once when the app connects again', async () => {
    const app = await startApp();
    app.store.connectIntradayAlerts(app.connections);
    expect(app.connections.api.onLiveScanUpdate).toHaveBeenCalledOnce();
  });
});

describe('alerts for watchlists', () => {
  const list = (id: number, ...names: string[]): Watchlist =>
    ({ id, name: `L${id}`, items: names.map((symbol) => ({ exchange: 'X', symbol, name: null })) }) as unknown as Watchlist;

  it('follow the lists of their database, also while another one is open', async () => {
    const app = await startApp();
    app.open.watchlists = [list(1, 'A'), list(2, 'B')];
    await app.store.loadIntradayAlerts();
    await app.store.changeIntradayAlertSettings({ symbols: 'watchlists', watchlistIds: [1], watchlistDatabase: 'E:\\db' });
    await app.tell(update(1));
    await app.tell(update(2, { added: [match('A', 2), match('B', 2)] }));
    expect(symbols(app.state().history)).toEqual(['A']);
    // A symbol that was put on the list counts from the next pass.
    app.open.watchlists = [list(1, 'A', 'C'), list(2, 'B')];
    await app.tell(update(3, { added: [match('C', 3), match('B', 3)] }));
    expect(symbols(app.state().history)).toEqual(['C', 'A']);
    // The other database has another list under the same number.
    Object.assign(app.open, { databasePath: 'E:\\other', watchlists: [list(1, 'B')] });
    await app.tell(update(4, { added: [match('C', 4), match('B', 4)] }));
    expect(symbols(app.state().history)).toEqual(['C', 'C', 'A']);
  });

  it('are none when the lists of the choice are not known', async () => {
    const app = await startApp();
    app.open.watchlists = [list(1, 'A')];
    await app.store.loadIntradayAlerts();
    await app.store.changeIntradayAlertSettings({ symbols: 'watchlists', watchlistIds: [1], watchlistDatabase: 'E:\\other' });
    await app.tell(update(1));
    await app.tell(update(2, { added: [match('A', 2)] }));
    expect(app.state().history).toEqual([]);
  });
});

describe('the settings file', () => {
  it('keeps everything else, and gets back what another save took away', async () => {
    const app = await startApp();
    await app.tell(update(1));
    await app.tell(update(2, { added: [match('A', 2)] }));
    expect(platform.saved).toMatchObject({ defaultExchange: 'X', eodAlertRules: [], eodAlertHistory: [] });
    expect((platform.saved.pluginConfigurations as Record<string, unknown>)['eod.alerts']).toEqual({ checkedThrough: { r1: '2026-09-30' } });
    // A window writes back an older copy of the file.
    platform.saved = { ...platform.saved, defaultExchange: 'Y', pluginConfigurations: {} };
    await app.tell(update(3, { added: [match('B', 3)] }));
    expect(symbols(savedBag().history)).toEqual(['B', 'A']);
    expect(platform.saved.defaultExchange).toBe('Y');
  });

  it('keeps an alert when a window saves the copy it read just before', async () => {
    const app = await startApp();
    await app.tell(update(1));
    const { readAppSettings, writeAppSettings } = app.settingsService;
    const copy = await readAppSettings();
    await app.tell(update(2, { added: [match('A', 2)] }));
    await writeAppSettings({ ...copy, defaultExchange: 'Y' });
    await app.settle();
    expect(symbols(savedBag().history)).toEqual(['A']);
    expect(platform.saved.defaultExchange).toBe('Y');
    // A later save that holds the alerts is left alone.
    const writes = platform.writes;
    await writeAppSettings({ ...(await readAppSettings()), defaultExchange: 'Z' });
    await app.settle();
    expect(platform.writes).toBe(writes + 1);
  });

  it('keeps what a window saves while an alert is being saved', async () => {
    const app = await startApp();
    await app.tell(update(1));
    const { readAppSettings, writeAppSettings } = app.settingsService;
    const copy = await readAppSettings();
    let letGo = () => undefined as void;
    // The save of the alert has read the file, and reaches the disk only after the window's save.
    platform.hold = () => {
      platform.hold = null;
      return new Promise((resolve) => { letGo = resolve; });
    };
    const told = app.tell(update(2, { added: [match('A', 2)] }));
    await vi.waitFor(() => expect(platform.hold).toBeNull());
    await writeAppSettings({ ...copy, defaultExchange: 'Y', eodAlertHistory: [] });
    expect(platform.saved.defaultExchange).toBe('Y');
    letGo();
    await told;
    await app.settle();
    expect(symbols(savedBag().history)).toEqual(['A']);
    expect(platform.saved.defaultExchange).toBe('Y');
  });

  it('that cannot be read is not written over, and is read again at the next pass', async () => {
    const before = structuredClone(platform.saved);
    platform.readError = 'Busy.';
    const app = await startApp();
    await app.store.loadIntradayAlerts();
    expect(app.state()).toMatchObject({ loaded: false, error: 'The alerts could not be read: Busy.' });
    await app.store.changeIntradayAlertSettings({ enabled: false });
    await app.store.clearIntradayAlerts();
    platform.readError = '';
    expect(platform.saved).toEqual(before);
    await app.tell(update(2, { added: [match('A', 2)] }));
    expect(app.state()).toMatchObject({ loaded: true, error: null });
    expect(symbols(savedBag().history)).toEqual(['A']);
  });

  it('that cannot be written is told once, and the alerts still come', async () => {
    const app = await startApp();
    await app.tell(update(1));
    platform.writeError = 'Disk full.';
    await app.tell(update(2, { added: [match('A', 2)] }));
    await app.tell(update(3, { added: [match('B', 3)] }));
    expect(app.toasts.map(([message, type]) => `${type}: ${message}`)).toEqual([
      expect.stringContaining('info: X:A'), 'error: The alerts could not be saved: Disk full.', expect.stringContaining('info: X:B'),
    ]);
    platform.writeError = '';
    await app.tell(update(4, { added: [match('C', 4)] }));
    expect(symbols(savedBag().history)).toEqual(['C', 'B', 'A']);
    expect(app.state().error).toBeNull();
  });
});
