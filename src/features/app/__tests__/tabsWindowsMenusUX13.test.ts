import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chartTabDropIndex } from '@/components/ChartTabs';
import { buildAppMenuBar, type AppMenuBarState, type AppMenuItem } from '@/features/app/appMenuModel';
import { menuItemShortcut } from '@/features/app/commandPaletteSources';
import { WINDOW_PLACES_KEY, rememberWindowPlace, rememberedWindowPlace } from '@/store/windowPlaces';

const STATE: AppMenuBarState = {
  timeframe: 'D', chartType: 'candles', adjustedMode: false, includeDividendAdjustments: false, includeRightsAdjustments: false,
  layoutMode: 'single', sidebarVisible: true, ohlcvBarVisible: true, statusBarVisible: true, magnetEnabled: false,
  showSplitEvents: true, showBonusEvents: true, showDividendEvents: true, showRightsEvents: true,
  showSymbolChangeEvents: true, showNameChangeEvents: true,
};

const drawItems = (activeDrawingTool?: string): AppMenuItem[] =>
  buildAppMenuBar({ ...STATE, activeDrawingTool }, []).find((menu) => menu.id === 'draw')?.items ?? [];

describe('UX-13: the menus', () => {
  it('ticks the picked drawing tool, and only that one', () => {
    const ticked = drawItems('trendline').filter((item) => item.kind === 'command' && item.checked);
    expect(ticked.map((item) => item.id)).toEqual(['draw-trendline']);
    // A tool that is not in the menu leaves every tool there without a tick.
    expect(drawItems('crosshair').filter((item) => item.kind === 'command' && item.command === 'menu:setDrawingTool' && item.checked)).toEqual([]);
  });

  it('ticks the magnet that is on, weak or strong', () => {
    const ticked = (state: Partial<AppMenuBarState>) => (buildAppMenuBar({ ...STATE, ...state }, []).find((menu) => menu.id === 'draw')?.items ?? [])
      .filter((item) => item.kind === 'command' && item.checked).map((item) => item.id);
    expect(ticked({ magnetStrength: 'strong' })).toEqual([]);
    expect(ticked({ magnetEnabled: true })).toEqual(['draw-magnet', 'draw-magnet-weak']);
    expect(ticked({ magnetEnabled: true, magnetStrength: 'strong' })).toEqual(['draw-magnet', 'draw-magnet-strong']);
  });

  it('shows the keys that work', () => {
    const shortcuts = Object.fromEntries(drawItems().map((item) => [item.id, menuItemShortcut(item)]));
    expect(shortcuts).toMatchObject({ 'draw-hline': 'H', 'draw-trendline': 'L', 'draw-undo': 'Ctrl+Z' });
    expect(shortcuts['draw-fib']).toBeUndefined();
    expect(menuItemShortcut({ kind: 'separator', id: 'x' })).toBeUndefined();
  });
});

describe('UX-13: a dragged tab', () => {
  it('goes after each tab whose middle the pointer has passed', () => {
    const others = [{ left: 0, width: 100 }, { left: 200, width: 160 }];
    expect(chartTabDropIndex(others, 10)).toBe(0);
    expect(chartTabDropIndex(others, 51)).toBe(1);
    expect(chartTabDropIndex(others, 279)).toBe(1);
    expect(chartTabDropIndex(others, 281)).toBe(2);
    expect(chartTabDropIndex([], 50)).toBe(0);
  });
});

describe('UX-13: where a window was left', () => {
  const kept = new Map<string, string>();
  const bounds = { x: 10, y: 20, width: 500, height: 400 };

  beforeEach(() => {
    kept.clear();
    vi.useFakeTimers();
    vi.stubGlobal('window', {
      localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is written once the window rests, and read again', async () => {
    rememberWindowPlace('rest', bounds);
    rememberWindowPlace('rest', { ...bounds, x: 30.4 });
    expect(kept.size).toBe(0);
    expect(rememberedWindowPlace('rest')?.x).toBe(30.4);
    await vi.advanceTimersByTimeAsync(400);
    expect(JSON.parse(kept.get(WINDOW_PLACES_KEY) ?? '{}')).toEqual({ rest: { ...bounds, x: 30 } });
    expect(rememberedWindowPlace('rest')?.x).toBe(30);
    expect(rememberedWindowPlace('other')).toBeNull();
  });

  it('is one place for the windows of all charts', async () => {
    rememberWindowPlace('drawing-properties:0b8f1c1e-1111-4222-8333-444455556666', bounds);
    await vi.advanceTimersByTimeAsync(400);
    expect(rememberedWindowPlace('drawing-properties:9c8f1c1e-1111-4222-8333-444455557777')).toEqual(bounds);
  });

  it('is left out when what was stored cannot be used', () => {
    for (const text of ['no json', '[]', 'null', '{"broken":{"x":1}}', '{"broken":{"x":1,"y":1,"width":0,"height":5}}']) {
      kept.set(WINDOW_PLACES_KEY, text);
      expect(rememberedWindowPlace('broken')).toBeNull();
    }
  });
});
