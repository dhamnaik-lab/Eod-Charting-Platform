import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAppMenuBar, type AppMenuBarState } from '../appMenuModel';
import {
  PALETTE_DRAWING_TOOLS,
  PALETTE_SCORE,
  PALETTE_SHORTCUTS,
  buildIndicatorItems,
  buildThemeItems,
  buildToolItems,
  flattenMenuCommands,
  paletteItemSuffix,
  parsePaletteQuery,
  pushRecentPaletteId,
  rankPaletteItems,
  scorePaletteMatch,
  selectPaletteItems,
  type PaletteSourceItem,
} from '../commandPaletteSources';

const readSource = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

const MENU_STATE: AppMenuBarState = {
  timeframe: 'D',
  chartType: 'candles',
  adjustedMode: false,
  includeDividendAdjustments: false,
  includeRightsAdjustments: false,
  layoutMode: 'single',
  sidebarVisible: true,
  ohlcvBarVisible: true,
  statusBarVisible: true,
  magnetEnabled: false,
  showSplitEvents: true,
  showBonusEvents: true,
  showDividendEvents: true,
  showRightsEvents: true,
  showSymbolChangeEvents: true,
  showNameChangeEvents: true,
};

const item = (id: string, label: string, kind: PaletteSourceItem['kind'] = 'command'): PaletteSourceItem => ({
  id,
  kind,
  label,
  category: 'Test',
});

describe('parsePaletteQuery', () => {
  it('maps prefixes to filters and strips them from the term', () => {
    expect(parsePaletteQuery('> scan')).toEqual({ filter: 'commands', term: 'scan', prefix: '>' });
    expect(parsePaletteQuery('@rsi')).toEqual({ filter: 'indicators', term: 'rsi', prefix: '@' });
    expect(parsePaletteQuery('#fib')).toEqual({ filter: 'tools', term: 'fib', prefix: '#' });
    expect(parsePaletteQuery(':')).toEqual({ filter: 'themes', term: '', prefix: ':' });
  });

  it('keeps plain text unfiltered', () => {
    expect(parsePaletteQuery('  RELIANCE ')).toEqual({ filter: 'all', term: 'RELIANCE', prefix: null });
  });
});

describe('scorePaletteMatch', () => {
  it('ranks exact > prefix > word-prefix > substring > fuzzy > none', () => {
    expect(scorePaletteMatch('Scanner', 'scanner')).toBe(PALETTE_SCORE.exact);
    expect(scorePaletteMatch('Scanner', 'scan')).toBe(PALETTE_SCORE.prefix);
    expect(scorePaletteMatch('Open Scanner', 'scan')).toBe(PALETTE_SCORE.wordPrefix);
    expect(scorePaletteMatch('Rescanner', 'scan')).toBe(PALETTE_SCORE.substring);
    const fuzzy = scorePaletteMatch('Simple Moving Average', 'sma');
    expect(fuzzy).toBeGreaterThan(0);
    expect(fuzzy).toBeLessThan(PALETTE_SCORE.substring);
    expect(scorePaletteMatch('Scanner', 'xyz')).toBe(0);
  });
});

describe('rankPaletteItems / selectPaletteItems', () => {
  const items = [
    item('cmd:a', 'Open Scanner'),
    item('cmd:b', 'Scanner'),
    item('indicator:rsi', 'Relative Strength Index', 'indicator'),
    item('tool:fib', 'Fibonacci Retracement', 'tool'),
    item('theme:dark', 'Theme: Dark', 'theme'),
    item('menu:tf-d', 'Daily', 'menu'),
  ];

  it('orders by score and keeps input order for ties', () => {
    expect(rankPaletteItems(items, 'scanner').map((entry) => entry.id)).toEqual(['cmd:b', 'cmd:a']);
  });

  it('boosts recently used items', () => {
    const ranked = rankPaletteItems([item('x', 'Scan A'), item('y', 'Scan B')], 'scan', { recentIds: ['y'] });
    expect(ranked[0].id).toBe('y');
  });

  it('shows only commands and recent items for an empty unfiltered query', () => {
    const selected = selectPaletteItems(items, parsePaletteQuery(''), { recentIds: ['tool:fib'] });
    expect(selected.map((entry) => entry.id)).toEqual(['tool:fib', 'cmd:a', 'cmd:b']);
  });

  it('applies prefix filters, listing every match for an empty term', () => {
    expect(selectPaletteItems(items, parsePaletteQuery('@')).map((entry) => entry.id)).toEqual(['indicator:rsi']);
    expect(selectPaletteItems(items, parsePaletteQuery('#')).map((entry) => entry.id)).toEqual(['tool:fib']);
    expect(selectPaletteItems(items, parsePaletteQuery(':')).map((entry) => entry.id)).toEqual(['theme:dark']);
    expect(selectPaletteItems(items, parsePaletteQuery('>')).map((entry) => entry.kind)).toEqual([
      'command',
      'command',
      'menu',
    ]);
  });

  it('respects the limit', () => {
    expect(selectPaletteItems(items, parsePaletteQuery('#'), { limit: 0 })).toEqual([]);
  });
});

describe('flattenMenuCommands', () => {
  const menus = buildAppMenuBar(MENU_STATE, []);

  it('flattens real menu commands with shortcuts and payloads', () => {
    const flat = flattenMenuCommands(menus);
    const daily = flat.find((entry) => entry.id === 'menu:tf-d');
    expect(daily).toMatchObject({ label: 'Daily', command: 'menu:setTimeframe', payload: 'D', shortcut: 'D' });
    expect(new Set(flat.map((entry) => entry.id)).size).toBe(flat.length);
    expect(flat.some((entry) => entry.id === 'menu:quote-editor')).toBe(true);
  });

  it('excludes commands and labels covered by richer sources', () => {
    const flat = flattenMenuCommands(menus, {
      excludeCommands: ['menu:addIndicator', 'menu:setDrawingTool'],
      excludeLabels: ['Import Data...', 'Intraday Settings...'],
    });
    expect(flat.some((entry) => entry.command === 'menu:addIndicator')).toBe(false);
    expect(flat.some((entry) => entry.command === 'menu:setDrawingTool')).toBe(false);
    expect(flat.some((entry) => entry.id === 'menu:import-data')).toBe(false);
    expect(flat.some((entry) => entry.id === 'menu:intraday-settings')).toBe(false);
  });
});

describe('source builders', () => {
  it('builds indicator, tool and theme items with stable ids', () => {
    const [indicator] = buildIndicatorItems([
      { id: 'RSI', label: 'Relative Strength Index', shortLabel: 'RSI', description: 'Momentum', group: 'momentum' },
    ]);
    expect(indicator).toMatchObject({ id: 'indicator:RSI', kind: 'indicator', keywords: ['RSI', 'momentum'] });

    const tools = buildToolItems([{ id: 'hline', title: 'Horizontal Line' }, { id: 'hline', title: 'Dup' }]);
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({ id: 'tool:hline', shortcut: 'H' });

    const themes = buildThemeItems([{ id: 'dark', label: 'Dark' }], { id: 'system', label: 'System (follow OS)' });
    expect(themes.map((entry) => entry.id)).toEqual(['theme:system', 'theme:dark']);
    expect(paletteItemSuffix('theme:dark')).toBe('dark');
  });

  it('keeps recent ids most-recent-first, unique and capped', () => {
    expect(pushRecentPaletteId(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c']);
    expect(pushRecentPaletteId(['a', 'b'], 'c', 2)).toEqual(['c', 'a']);
  });
});

describe('palette drift locks', () => {
  it('mirrors every ChartToolDock drawing tool id and title', () => {
    const dock = readSource('src/components/ChartToolDock.tsx');
    const start = dock.indexOf('export const PRIMARY_DRAWING_TOOLS');
    const end = dock.indexOf('export const DRAWING_TOOL_META_BY_ID');
    const slice = dock.slice(start, end);
    const dockIds = [...slice.matchAll(/\{ id: '([^']+)'/g)].map((match) => match[1]);
    expect(PALETTE_DRAWING_TOOLS.map((tool) => tool.id)).toEqual(dockIds);
    for (const tool of PALETTE_DRAWING_TOOLS) {
      const quoted = tool.title.includes("'") ? `"${tool.title}"` : `'${tool.title}'`;
      expect(slice).toContain(`title: ${quoted}`);
    }
  });

  it('only shows shortcuts that the Keyboard Shortcuts dialog documents', () => {
    const dialog = readSource('src/components/KeyboardShortcutsDialog.tsx');
    expect(dialog).toContain('D / W / M / Q / Y');
    for (const [id, key] of Object.entries(PALETTE_SHORTCUTS)) {
      if (id.startsWith('menu:tf-')) continue;
      expect(dialog).toContain(`'${key}'`);
    }
    expect(dialog).toContain('Ctrl+Shift+P');
  });

  it('wires the palette to the shared sources and Ctrl+Shift+P', () => {
    const palette = readSource('src/components/CommandPalette.tsx');
    expect(palette).toContain("from '@/features/app/commandPaletteSources'");
    for (const name of ['parsePaletteQuery(', 'selectPaletteItems(', 'flattenMenuCommands(', 'pushRecentPaletteId(']) {
      expect(palette).toContain(name);
    }
    expect(palette).toMatch(/e\.shiftKey && e\.key\.toLowerCase\(\) === 'p'/);
    expect(palette).toContain('listCommandPaletteItems');
  });
});
