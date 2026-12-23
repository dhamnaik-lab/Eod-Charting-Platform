import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdjustedEodRefreshEvent } from '@/types/desktop';
import { useBhavcopyStore } from '@/plugins/india-bhavcopy/bhavcopyStore';

const bridge = vi.hoisted(() => ({
  emit: null as ((event: unknown) => void) | null,
  unsubscribe: vi.fn(),
}));

vi.mock('@/platform', () => ({
  getDesktopApi: () => ({
    onDownloadProgress: () => () => {},
    onDownloadResult: () => () => {},
    onAdjustedEodRefresh: (callback: (event: unknown) => void) => {
      bridge.emit = callback;
      return bridge.unsubscribe;
    },
  }),
}));

const event = (state: AdjustedEodRefreshEvent['state'], processed: number, message: string): AdjustedEodRefreshEvent =>
  ({ state, processed, total: 3, message });

describe('adjusted refresh after a daily update', () => {
  beforeEach(() => {
    bridge.unsubscribe.mockClear();
    useBhavcopyStore.setState({ adjustedRefresh: null });
    useBhavcopyStore.getState().clearLogs();
  });

  it('shows every step live but logs only the start and the end', () => {
    const stop = useBhavcopyStore.getState().initGlobalListeners(() => {});
    bridge.emit?.(event('running', 0, 'Refreshing adjusted prices in the background.'));
    bridge.emit?.(event('running', 1, 'Refreshing adjusted prices: 1 of 3.'));
    bridge.emit?.(event('running', 2, 'Refreshing adjusted prices: 2 of 3.'));
    expect(useBhavcopyStore.getState().adjustedRefresh?.message).toBe('Refreshing adjusted prices: 2 of 3.');
    bridge.emit?.(event('complete', 3, 'Adjusted prices refreshed: 1 updated, 2 already current.'));
    expect(useBhavcopyStore.getState().adjustedRefresh?.state).toBe('complete');
    expect(useBhavcopyStore.getState().logs.map(({ level, message }) => [level, message])).toEqual([
      ['info', 'Refreshing adjusted prices in the background.'],
      ['success', 'Adjusted prices refreshed: 1 updated, 2 already current.'],
    ]);
    stop();
    expect(bridge.unsubscribe).toHaveBeenCalledOnce();
  });

  it('keeps a running refresh when the log is cleared and drops a finished one', () => {
    useBhavcopyStore.getState().initGlobalListeners(() => {});
    bridge.emit?.(event('running', 1, 'Refreshing adjusted prices: 1 of 3.'));
    useBhavcopyStore.getState().clearLogs();
    expect(useBhavcopyStore.getState().adjustedRefresh?.state).toBe('running');
    bridge.emit?.(event('failed', 1, 'Adjusted prices are not fully refreshed: disk full.'));
    expect(useBhavcopyStore.getState().logs.at(-1)?.level).toBe('warning');
    useBhavcopyStore.getState().clearLogs();
    expect(useBhavcopyStore.getState().adjustedRefresh).toBeNull();
  });
});
