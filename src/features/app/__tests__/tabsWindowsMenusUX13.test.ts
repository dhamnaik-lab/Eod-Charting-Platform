import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chartTabDropIndex } from '@/components/ChartTabs';
import { buildAppMenuBar, type AppMenuBarState, type AppMenuItem } from '@/features/app/appMenuModel';
import { menuItemShortcut } from '@/features/app/commandPaletteSources';
import { dispatchMenuCommand, type MenuRouterChartHandle } from '@/features/app/menuCommandRouter';
import { ADVANCED_DRAWING_TOOLS, PRIMARY_DRAWING_TOOLS } from '@/components/ChartToolDock';
import { isPointerTool } from '@/components/DrawingToolGroups';
import { useChartStore } from '@/store/chartStore';
import { getUiStoreState } from '@/store/uiStore';
import { WINDOW_PLACES_KEY, rememberWindowPlace, rememberedWindowPlace } from '@/store/windowPlaces';

const STATE: AppMenuBarState = {
  timeframe: 'D', chartType: 'candles', adjustedMode: false, includeDividendAdjustments: false, includeRightsAdjustments: false,
  layoutMode: 'single', sidebarVisible: true, ohlcvBarVisible: true, statusBarVisible: true, magnetEnabled: false,
  showSplitEvents: true, showBonusEvents: true, showDividendEvents: true, showRightsEvents: true,
  showSymbolChangeEvents: true, showNameChangeEvents: true,
};

type Command = Extract<AppMenuItem, { kind: 'command' }>;
/** Every command of the Draw menu, those of its submenus too. */
const drawCommands = (state: Partial<AppMenuBarState> = {}): Command[] => {
  const commandsOf = (items: readonly AppMenuItem[]): Command[] => items.flatMap((item) =>
    (item.kind === 'command' ? [item] : item.kind === 'submenu' ? commandsOf(item.items) : []));
  return commandsOf(buildAppMenuBar({ ...STATE, drawingBarVisible: false, ...state }, []).find((menu) => menu.id === 'draw')?.items ?? []);
};
const ticked = (state: Partial<AppMenuBarState>) => drawCommands(state).filter((item) => item.checked).map((item) => item.id);

describe('UX-13: the menus', () => {
  it('ticks the picked drawing tool, and only that one', () => {
    expect(ticked({ activeDrawingTool: 'trendline' })).toEqual(['draw-trendline']);
    expect(ticked({ activeDrawingTool: 'gannBox' })).toEqual(['draw-gannBox']);
    // A tool that is not in the menu leaves every tool there without a tick.
    expect(ticked({ activeDrawingTool: 'crosshair' })).toEqual([]);
  });

  it('has every tool of the dock, by its one name, and each of them can be picked', () => {
    const tools = drawCommands().filter((item) => item.command === 'menu:setDrawingTool');
    const drawing = ADVANCED_DRAWING_TOOLS.concat(PRIMARY_DRAWING_TOOLS).filter((tool) => !isPointerTool(tool.id));
    expect(tools.map((item) => item.payload).sort()).toEqual(['cursor', ...drawing.map((tool) => tool.id)].sort());
    const handle = { ...useChartStore.getState(), getActiveSelectedDrawingId: () => null } as MenuRouterChartHandle;
    for (const tool of drawing) {
      expect(tools.find((item) => item.payload === tool.id)?.label, tool.id).toBe(tool.title);
      dispatchMenuCommand('menu:setDrawingTool', tool.id, handle);
      expect(getUiStoreState().activeDrawingTool).toBe(tool.id);
    }
    dispatchMenuCommand('menu:setDrawingTool', 'no such tool', handle);
    expect(getUiStoreState().activeDrawingTool).toBe(drawing[drawing.length - 1].id);
    dispatchMenuCommand('menu:setDrawingTool', 'cursor', handle);
  });

  it('reaches the drawings of the chart', () => {
    const [showDrawings, lockDrawings, orderDrawing] = [vi.fn(), vi.fn(), vi.fn()];
    const handle = { showDrawings, lockDrawings, orderDrawing, getActiveSelectedDrawingId: () => 'mine' } as unknown as MenuRouterChartHandle;
    const run = (id: string) => {
      const item = drawCommands().find((entry) => entry.id === id)!;
      dispatchMenuCommand(item.command, item.payload, handle);
    };
    run('draw-hide-all');
    expect(getUiStoreState().drawingsHidden).toBe(true);
    run('draw-show-hidden');
    expect(getUiStoreState().drawingsHidden).toBe(false);
    // Those that were hidden one by one come back only when it is asked again.
    expect(showDrawings).not.toHaveBeenCalled();
    run('draw-show-hidden');
    run('draw-hide');
    run('draw-lock-all');
    run('draw-unlock-all');
    run('draw-front');
    run('draw-back');
    expect(showDrawings.mock.calls).toEqual([[true], [false, 'mine']]);
    expect(lockDrawings.mock.calls).toEqual([[true], [false]]);
    expect(orderDrawing.mock.calls).toEqual([['mine', 'front'], ['mine', 'back']]);
    run('draw-list');
    expect(getUiStoreState().drawingListOpen).toBe(true);
    getUiStoreState().closeDrawingList();
    for (const [id, field] of [['draw-keep', 'keepDrawing'], ['draw-bar', 'drawingBarVisible']] as const) {
      const before = getUiStoreState()[field];
      run(id);
      expect(getUiStoreState()[field]).toBe(!before);
      expect(ticked({ [field]: true })).toEqual([id]);
      run(id);
    }
  });

  it('ticks the magnet that is on, weak or strong', () => {
    expect(ticked({ magnetStrength: 'strong' })).toEqual([]);
    expect(ticked({ magnetEnabled: true })).toEqual(['draw-magnet', 'draw-magnet-weak']);
    expect(ticked({ magnetEnabled: true, magnetStrength: 'strong' })).toEqual(['draw-magnet', 'draw-magnet-strong']);
  });

  it('shows the keys that work', () => {
    const shortcuts = Object.fromEntries(drawCommands().map((item) => [item.id, menuItemShortcut(item)]));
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
