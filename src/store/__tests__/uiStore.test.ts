import { afterEach, describe, expect, it, vi } from 'vitest';

describe('uiStore magnet preference', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('restores the saved state and writes subsequent changes', async () => {
    const values = new Map([['eod-chart.magnet.enabled.v1', '1']]);
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });

    const { useUiStore } = await import('@/store/uiStore');

    expect(useUiStore.getState().magnetEnabled).toBe(true);

    useUiStore.getState().toggleMagnet();

    expect(useUiStore.getState().magnetEnabled).toBe(false);
    expect(values.get('eod-chart.magnet.enabled.v1')).toBe('0');
  });

  it('starts with a weak magnet, and remembers the strong one when it is chosen, which turns it on', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });
    const open = async () => {
      vi.resetModules();
      return (await import('@/store/uiStore')).useUiStore;
    };

    const first = await open();
    expect(first.getState()).toMatchObject({ magnetEnabled: false, magnetStrength: 'weak' });
    first.getState().setMagnetStrength('strong');
    expect(first.getState()).toMatchObject({ magnetEnabled: true, magnetStrength: 'strong' });
    expect((await open()).getState()).toMatchObject({ magnetEnabled: true, magnetStrength: 'strong' });
  });

  it('restores and persists autoChartPatternsEnabled preference (ACP-03)', async () => {
    const values = new Map([['eod-chart.auto-chart-patterns.enabled.v2', '1']]);
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });

    const { useUiStore } = await import('@/store/uiStore');

    expect(useUiStore.getState().autoChartPatternsEnabled).toBe(true);

    useUiStore.getState().toggleAutoChartPatterns();
    expect(useUiStore.getState().autoChartPatternsEnabled).toBe(false);
    expect(values.get('eod-chart.auto-chart-patterns.enabled.v2')).toBe('0');

    useUiStore.getState().setAutoChartPatternsEnabled(true);
    expect(useUiStore.getState().autoChartPatternsEnabled).toBe(true);
    expect(values.get('eod-chart.auto-chart-patterns.enabled.v2')).toBe('1');
  });

  it('ignores the v1 auto-recognize value saved by the old click-to-enable button (CP-1)', async () => {
    const values = new Map([['eod-chart.auto-chart-patterns.enabled.v1', '1']]);
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });

    const { useUiStore } = await import('@/store/uiStore');

    expect(useUiStore.getState().autoChartPatternsEnabled).toBe(false);
  });
});

describe('uiStore chart toolbar actions', () => {
  afterEach(() => {
    vi.resetModules();
  });

  it('opens the custom formula dialog and issues distinct screenshot requests', async () => {
    const { useUiStore } = await import('@/store/uiStore');

    useUiStore.getState().openCustomFormulaDialog();
    expect(useUiStore.getState().customFormulaDialogOpen).toBe(true);

    useUiStore.getState().requestChartScreenshot('save');
    expect(useUiStore.getState().chartScreenshotRequest).toEqual({
      action: 'save',
      requestCount: 1,
    });

    useUiStore.getState().requestChartScreenshot('copy');
    expect(useUiStore.getState().chartScreenshotRequest).toEqual({
      action: 'copy',
      requestCount: 2,
    });
  });
});
