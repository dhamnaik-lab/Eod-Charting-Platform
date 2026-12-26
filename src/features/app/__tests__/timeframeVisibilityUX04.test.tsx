import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ChartTimeframe } from '@/engine/types';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { chartTabTimeframeLabel } from '@/features/charts/chartTimeFrameMenu';
import type { ChartTabState } from '@/store/chartStoreTypes';

const shown = vi.hoisted(() => ({ tabs: [] as unknown[] }));
vi.mock('@/store/chartStore', () => ({
  useChartStore: (selector: (state: object) => unknown) =>
    selector({ chartTabs: shown.tabs, activeChartTabId: 'one', activateChartTab: () => {} }),
}));

import { ChartTabs } from '@/components/ChartTabs';
import { TileHeader } from '@/components/TileHeader';
import { buildAppMenuBar, type AppMenuBarState, type AppMenuItem } from '../appMenuModel';
import {
  buildTimeframeItems,
  flattenMenuCommands,
  parsePaletteQuery,
  selectPaletteItems,
  typedTimeframeFirst,
} from '../commandPaletteSources';
import { dispatchMenuCommand, type MenuRouterChartHandle } from '../menuCommandRouter';

const tab = (id: string, timeframe: ChartTimeframe, symbol: string | null = 'ABC'): ChartTabState => ({
  ...createBlankChartTab(1),
  id,
  timeframe,
  ...(symbol ? { title: `NSE:${symbol}`, instrument: { symbol, exchange: 'NSE' } } : {}),
});

function timeframeMenu(timeframe: string): AppMenuItem[] {
  const menus = buildAppMenuBar({ timeframe } as AppMenuBarState, []);
  const submenu = menus.flatMap((menu) => menu.items).find((item) => item.id === 'timeframe');
  return submenu?.kind === 'submenu' ? submenu.items : [];
}
const ticked = (timeframe: string) =>
  timeframeMenu(timeframe).flatMap((item) => (item.kind === 'command' && item.checked ? [item.label] : []));

describe('UX-04 the time frame of a tab and a tile', () => {
  it.each(['D', 'W', 'M', '3D', '1m', '5m', '75m', '4h', '100t', '30s', '10r'])('is the short text %s', (timeframe) => {
    expect(chartTabTimeframeLabel({ instrument: {}, timeframe })).toBe(timeframe);
  });

  it('is not there without a symbol or a readable time frame', () => {
    expect(chartTabTimeframeLabel({ instrument: null, timeframe: '5m' })).toBeNull();
    expect(chartTabTimeframeLabel({ instrument: {} })).toBeNull();
    expect(chartTabTimeframeLabel({ instrument: {}, timeframe: 'nonsense' })).toBeNull();
  });

  it('tells two tabs of one symbol apart, for a screen reader too', () => {
    shown.tabs = [tab('one', 'D'), tab('two', '5m'), tab('three', 'D', null)];
    const markup = renderToStaticMarkup(createElement(ChartTabs));
    expect([...markup.matchAll(/data-tab-timeframe[^>]*>([^<]+)</g)].map((match) => match[1])).toEqual(['D', '5m']);
    expect(markup).toContain('aria-label="NSE:ABC (Daily)"');
    expect(markup).toContain('aria-label="NSE:ABC (5 minutes)"');
  });

  it('stands in the tile header, and a minute is not written like a month', () => {
    const tile = (timeframe: ChartTimeframe) => renderToStaticMarkup(createElement(TileHeader, { tab: tab('one', timeframe) }));
    expect(tile('1m')).toMatch(/data-tile-timeframe[^>]*title="1 minute">1m</);
    expect(tile('M')).toMatch(/data-tile-timeframe[^>]*title="Monthly">M</);
    expect(tile('1m').match(/data-tile-timeframe[^>]*>/)![0]).not.toContain('uppercase');
    expect(renderToStaticMarkup(createElement(TileHeader, { tab: tab('one', 'D', null) }))).not.toContain('data-tile-timeframe');
  });
});

describe('UX-04 the time frames of the Chart menu', () => {
  it('has the five old entries first, then intraday ones', () => {
    expect(timeframeMenu('D').map((item) => (item.kind === 'command' ? item.payload : '-'))).toEqual([
      'D', 'W', 'M', 'Q', 'Y', '-', '1m', '3m', '5m', '15m', '30m', '1h', '4h',
    ]);
    const ids = timeframeMenu('6M').map((item) => item.id);
    expect(ids.slice(0, 3)).toEqual(['tf-d', 'tf-w', 'tf-m']);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('always ticks the time frame of the chart, and only that one', () => {
    expect(ticked('D')).toEqual(['Daily']);
    expect(ticked('M')).toEqual(['Monthly']);
    expect(ticked('1m')).toEqual(['1 minute']);
    expect(ticked('5m')).toEqual(['5 minutes']);
    // Not in the short list, so added while the chart shows it.
    expect(ticked('75m')).toEqual(['75 minutes']);
    expect(ticked('100t')).toEqual(['100 ticks']);
    expect(ticked('3D')).toEqual(['3 days']);
  });

  it('sets an intraday time frame, and nothing for what is not one', () => {
    const setTimeframe = vi.fn();
    const chart = { setTimeframe, getActiveSelectedDrawingId: () => null } as unknown as MenuRouterChartHandle;
    for (const payload of ['5m', '100t', 'Q', 'nonsense', null, 5]) dispatchMenuCommand('menu:setTimeframe', payload, chart);
    expect(setTimeframe.mock.calls.flat()).toEqual(['5m', '100t', 'Q']);
  });
});

describe('UX-04 the time frames of the search', () => {
  const items = buildTimeframeItems(['75m']);
  const first = (query: string) => selectPaletteItems(items, parsePaletteQuery(query))[0]?.timeframe;

  it('finds each by its short text and by its words', () => {
    for (const [query, timeframe] of [
      ['5m', '5m'], ['> 5m', '5m'], ['15m', '15m'], ['5 minutes', '5m'], ['1h', '1h'], ['100t', '100t'],
      ['75m', '75m'], ['10r', '10r'], ['daily', 'D'], ['weekly', 'W'],
    ]) expect(first(query), query).toBe(timeframe);
    expect(selectPaletteItems(items, parsePaletteQuery('intraday')).some((item) => item.timeframe === 'D')).toBe(false);
  });

  it('puts the typed time frame above symbols that only contain the text', () => {
    const symbols = ['1005MFL30', '1015MFL24'].map((symbol) => ({ symbol: { symbol } }));
    const commands = (query: string) =>
      selectPaletteItems(items, parsePaletteQuery(query)).map((item) => ({ paletteId: item.id }));
    const order = (query: string, found = symbols) =>
      typedTimeframeFirst(query, found, commands(query)).map((row) => ('paletteId' in row ? row.paletteId : row.symbol.symbol));

    expect(order('5m').slice(0, 3)).toEqual(['timeframe:5m', '1005MFL30', '1015MFL24']);
    expect(order(' 5m ')[0]).toBe('timeframe:5m');
    expect(order('5m').filter((id) => id === 'timeframe:5m')).toHaveLength(1);
    expect(order('5m')).toHaveLength(symbols.length + commands('5m').length);
    // A symbol with that very name stays first, and so do symbols for words and single letters.
    expect(order('5m', [{ symbol: { symbol: '5M' } }])[0]).toBe('5M');
    expect(order('5 minutes')[0]).toBe('1005MFL30');
    expect(order('D')[0]).toBe('1005MFL30');
    expect(order('axis').slice(0, 2)).toEqual(['1005MFL30', '1015MFL24']);
  });

  it('keeps the ids and keys of the five old entries, and shows none before something is typed', () => {
    const old = flattenMenuCommands(buildAppMenuBar({ timeframe: 'D' } as AppMenuBarState, []))
      .filter((item) => item.shortcut && item.command === 'menu:setTimeframe');
    expect(old).toHaveLength(5);
    for (const { id, label, shortcut, category } of old) {
      expect(items.find((item) => item.id === id)).toMatchObject({ label, shortcut, category });
    }
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    expect(selectPaletteItems(items, parsePaletteQuery(''))).toEqual([]);
  });
});
