import { afterEach, describe, expect, it, vi } from 'vitest';

// Scanner roadmap, phase 9: the renderer side of the live feed.

const mock = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(), unlisten: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mock.listen }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); vi.resetModules(); });

async function api() {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  return (await import('../tauriDesktop')).getTauriDesktopApi()!;
}

describe('the live feed bridge', () => {
  it('sends only the fields of each contract', async () => {
    mock.invoke.mockResolvedValue({ version: 1 });
    const desktop = await api();
    const plain = { version: 1, extra: true } as never;
    await desktop.getLiveFeed(plain);
    await desktop.stopLiveFeed(plain);
    await desktop.saveWaitingLiveTicks(plain);
    const replay = { version: 1 as const, exchange: 'X', symbols: ['ABC'], day: '20261001', speed: '10x' as const, saveAsExchange: 'REPLAY' };
    await desktop.startLiveReplay({ ...replay, extra: 1 } as never);
    expect(mock.invoke.mock.calls).toEqual([
      ['get_live_feed', { input: { version: 1 } }],
      ['stop_live_feed', { input: { version: 1 } }],
      ['save_waiting_live_ticks', { input: { version: 1 } }],
      ['start_live_replay', { input: replay }],
    ]);
  });

  it('forgets kept daily answers when a feed saved ticks, and only then', async () => {
    let emit!: (event: unknown) => void;
    mock.listen.mockImplementation(async (name: string, callback: (event: unknown) => void) => {
      expect(name).toBe('live-feed:status');
      emit = callback;
      return mock.unlisten;
    });
    let reads = 0;
    mock.invoke.mockImplementation(async () => {
      reads += 1;
      return { bars: [] };
    });
    const desktop = await api();
    const daily = () => desktop.getEodData({ symbol: 'ABC', exchange: 'REPLAY' } as never);
    const heard = vi.fn();
    const unsubscribe = desktop.onLiveFeedStatus(heard);
    await vi.waitFor(() => expect(emit).toBeTypeOf('function'));
    await Promise.resolve();
    await daily();
    emit({ payload: { saves: 0 } });
    await daily();
    expect(reads).toBe(1);
    emit({ payload: { saves: 1 } });
    await daily();
    expect(reads).toBe(2);
    emit({ payload: { saves: 1 } });
    await daily();
    expect(reads).toBe(2);
    expect(heard).toHaveBeenCalledTimes(3);
    unsubscribe();
    expect(mock.unlisten).toHaveBeenCalledOnce();
  });
});
