import type { ChartTimeframe } from '@/engine/types';
import {
  buildChartTimeframeGroups,
  chartTimeframeButtonLabel,
  chartTimeframeName,
  chartTimeframeTooltip,
} from '@/features/charts/chartTimeFrameMenu';
import type { AppMenuItem, AppTopLevelMenu } from './appMenuModel';

/**
 * Pure source builders and ranking for the Command Palette (Smooth UI Phase 2, A2).
 * No store or DOM access: CommandPalette.tsx attaches the actions.
 */

export type PaletteItemKind = 'command' | 'menu' | 'indicator' | 'tool' | 'theme';

export type PaletteFilter = 'all' | 'commands' | 'indicators' | 'tools' | 'themes';

export interface PaletteSourceItem {
  id: string;
  kind: PaletteItemKind;
  label: string;
  category: string;
  keywords?: readonly string[];
  description?: string;
  icon?: string;
  shortcut?: string;
}

export interface MenuPaletteItem extends PaletteSourceItem {
  kind: 'menu';
  command: string;
  payload?: unknown;
}

export interface ParsedPaletteQuery {
  filter: PaletteFilter;
  term: string;
  prefix: string | null;
}

export const PALETTE_PREFIXES: Readonly<Record<string, Exclude<PaletteFilter, 'all'>>> = {
  '>': 'commands',
  '@': 'indicators',
  '#': 'tools',
  ':': 'themes',
};

export const PALETTE_PREFIX_HINT = '> commands  @ indicators  # tools  : themes';

/**
 * Shortcuts shown on palette rows, keyed by palette item id. Every value must also be
 * listed in KeyboardShortcutsDialog (locked by commandPaletteSources.test.ts).
 */
export const PALETTE_SHORTCUTS: Readonly<Record<string, string>> = {
  'menu:tf-d': 'D',
  'menu:tf-w': 'W',
  'menu:tf-m': 'M',
  'menu:tf-q': 'Q',
  'menu:tf-y': 'Y',
  'menu:draw-undo': 'Ctrl+Z',
  'menu:draw-redo': 'Ctrl+Y',
  'tool:cursor': 'C',
  'tool:crosshair': 'X',
  'tool:hline': 'H',
  'tool:vline': 'V',
  'tool:trendline': 'L',
};

/** UX-13: the shortcut of an entry of the menu bar, from the same list. */
export function menuItemShortcut(item: AppMenuItem): string | undefined {
  if (item.kind !== 'command') return undefined;
  const id = item.command === 'menu:setDrawingTool' ? `tool:${String(item.payload)}` : `menu:${item.id}`;
  return PALETTE_SHORTCUTS[id];
}

export function parsePaletteQuery(raw: string): ParsedPaletteQuery {
  const trimmed = raw.trimStart();
  const first = trimmed.charAt(0);
  const filter = PALETTE_PREFIXES[first];
  if (filter) {
    return { filter, term: trimmed.slice(1).trim(), prefix: first };
  }
  return { filter: 'all', term: raw.trim(), prefix: null };
}

export function paletteFilterAccepts(filter: PaletteFilter, kind: PaletteItemKind): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'commands':
      return kind === 'command' || kind === 'menu';
    case 'indicators':
      return kind === 'indicator';
    case 'tools':
      return kind === 'tool';
    case 'themes':
      return kind === 'theme';
  }
}

export const PALETTE_SCORE = {
  exact: 1000,
  prefix: 800,
  wordPrefix: 600,
  substring: 400,
  fuzzy: 200,
  recentBoost: 150,
} as const;

/** Scores one text against a term: exact > prefix > word-prefix > substring > fuzzy; 0 = no match. */
export function scorePaletteMatch(text: string, term: string): number {
  const needle = term.trim().toLowerCase();
  const hay = text.toLowerCase();
  if (needle.length === 0) return 1;
  if (hay.length === 0) return 0;
  if (hay === needle) return PALETTE_SCORE.exact;
  if (hay.startsWith(needle)) return PALETTE_SCORE.prefix;
  if (hay.split(/[^a-z0-9%]+/).some((word) => word.length > 0 && word.startsWith(needle))) {
    return PALETTE_SCORE.wordPrefix;
  }
  if (hay.includes(needle)) return PALETTE_SCORE.substring;

  // Ordered subsequence; tighter matches score higher, never reaching substring rank.
  let hayIndex = 0;
  let gaps = 0;
  let previous = -1;
  for (const ch of needle) {
    const found = hay.indexOf(ch, hayIndex);
    if (found === -1) return 0;
    if (previous !== -1) gaps += found - previous - 1;
    previous = found;
    hayIndex = found + 1;
  }
  return Math.max(PALETTE_SCORE.fuzzy - gaps * 5, PALETTE_SCORE.fuzzy / 2);
}

export function scorePaletteItem(item: PaletteSourceItem, term: string): number {
  let best = scorePaletteMatch(item.label, term);
  for (const keyword of item.keywords ?? []) {
    // Secondary fields never outrank an equally good label match.
    const score = scorePaletteMatch(keyword, term);
    if (score > 0) best = Math.max(best, score - 50);
  }
  if (best === 0 && term.trim().length > 0) {
    const categoryScore = scorePaletteMatch(item.category, term);
    if (categoryScore >= PALETTE_SCORE.substring) best = PALETTE_SCORE.fuzzy / 2;
  }
  return best;
}

export interface RankPaletteOptions {
  recentIds?: readonly string[];
  limit?: number;
}

/** Ranks matching items (stable for equal scores); recent ids get a boost. */
export function rankPaletteItems<T extends PaletteSourceItem>(
  items: readonly T[],
  term: string,
  options: RankPaletteOptions = {},
): T[] {
  const recent = new Set(options.recentIds ?? []);
  const scored: Array<{ item: T; score: number; order: number }> = [];
  items.forEach((item, order) => {
    const score = scorePaletteItem(item, term);
    if (score <= 0) return;
    scored.push({ item, score: score + (recent.has(item.id) ? PALETTE_SCORE.recentBoost : 0), order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  const ranked = scored.map((entry) => entry.item);
  return options.limit !== undefined ? ranked.slice(0, options.limit) : ranked;
}

/** Selects and ranks palette items for a parsed query. */
export function selectPaletteItems<T extends PaletteSourceItem>(
  items: readonly T[],
  query: ParsedPaletteQuery,
  options: RankPaletteOptions = {},
): T[] {
  const recent = new Set(options.recentIds ?? []);
  const accepted = items.filter((item) => paletteFilterAccepts(query.filter, item.kind));
  // Without a prefix or term, keep the short legacy command list plus recently used items.
  const pool =
    query.filter === 'all' && query.term.length === 0
      ? accepted.filter((item) => item.kind === 'command' || recent.has(item.id))
      : accepted;
  return rankPaletteItems(pool, query.term, options);
}

export function withPaletteShortcut<T extends PaletteSourceItem>(item: T): T {
  const shortcut = PALETTE_SHORTCUTS[item.id];
  return shortcut && !item.shortcut ? { ...item, shortcut } : item;
}

export function normalizePaletteLabel(label: string): string {
  return label.replace(/(\.{3}|…)$/, '').trim().toLowerCase();
}

export interface FlattenMenuOptions {
  /** Menu commands already covered by a richer source (e.g. indicators, drawing tools). */
  excludeCommands?: readonly string[];
  /** Labels already offered by another source; compared via normalizePaletteLabel. */
  excludeLabels?: readonly string[];
}

/** Flattens command items from the app menu bar, recursing through submenus. */
export function flattenMenuCommands(
  menus: readonly AppTopLevelMenu[],
  options: FlattenMenuOptions = {},
): MenuPaletteItem[] {
  const result: MenuPaletteItem[] = [];
  const seen = new Set<string>();
  const excludedCommands = new Set(options.excludeCommands ?? []);
  const excludedLabels = new Set((options.excludeLabels ?? []).map(normalizePaletteLabel));
  const visit = (items: readonly AppMenuItem[], path: string[]) => {
    for (const item of items) {
      if (item.kind === 'submenu') {
        visit(item.items, [...path, item.label]);
      } else if (item.kind === 'command') {
        const id = `menu:${item.id}`;
        if (seen.has(id) || excludedCommands.has(item.command)) continue;
        if (excludedLabels.has(normalizePaletteLabel(item.label))) continue;
        seen.add(id);
        result.push(
          withPaletteShortcut({
            id,
            kind: 'menu',
            label: item.label.replace(/(\.{3}|…)$/, ''),
            category: path.join(' › '),
            keywords: path,
            command: item.command,
            ...(item.payload !== undefined ? { payload: item.payload } : {}),
          }),
        );
      }
    }
  };
  for (const menu of menus) visit(menu.items, [menu.label]);
  return result;
}

export interface TimeframePaletteItem extends PaletteSourceItem {
  timeframe: ChartTimeframe;
}

/** Every time frame of the chart header's menu, the person's own ones too. Found by `5m`, `5 minutes` or `intraday`. */
export function buildTimeframeItems(customTimeframes: readonly ChartTimeframe[]): TimeframePaletteItem[] {
  return buildChartTimeframeGroups(customTimeframes).flatMap((group) =>
    group.entries.map((timeframe) => {
      // The five that have a key keep the id they had, for their shortcut and the recent list.
      const legacyId = `menu:tf-${timeframe.toLowerCase()}`;
      return withPaletteShortcut<TimeframePaletteItem>({
        id: /^[DWMQY]$/.test(timeframe) ? legacyId : `timeframe:${timeframe}`,
        kind: 'menu',
        label: chartTimeframeTooltip(timeframe),
        category: 'Chart › Timeframe',
        keywords: [
          'Chart',
          'Timeframe',
          'Time frame',
          chartTimeframeButtonLabel(timeframe),
          chartTimeframeName(timeframe),
          ...(group.id === 'days' ? [] : ['intraday']),
        ],
        timeframe,
      });
    }),
  );
}

/**
 * UX-04: `5m` and Enter opens the 5-minute chart, also in a database that has symbols
 * such as 1005MFL30. The time frame whose short text is the typed text goes above the
 * symbols, unless a symbol has that very name. D, W, M, Q and Y stay below the symbols:
 * one letter is the start of many of them.
 */
export function typedTimeframeFirst<S extends { symbol?: { symbol: string } }, C extends { paletteId?: string }>(
  term: string,
  symbols: readonly S[],
  commands: readonly C[],
): Array<S | C> {
  const typed = term.trim();
  const index = typed ? commands.findIndex((command) => command.paletteId === `timeframe:${typed}`) : -1;
  const symbolHasTheName = symbols.some((entry) => entry.symbol?.symbol.toUpperCase() === typed.toUpperCase());
  if (index < 0 || symbolHasTheName) return [...symbols, ...commands];
  return [commands[index], ...symbols, ...commands.slice(0, index), ...commands.slice(index + 1)];
}

export interface IndicatorSourceInput {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
  group: string;
}

export function buildIndicatorItems(catalog: readonly IndicatorSourceInput[]): PaletteSourceItem[] {
  return catalog.map((entry) => ({
    id: `indicator:${entry.id}`,
    kind: 'indicator',
    label: entry.label,
    category: 'Indicator',
    keywords: [entry.shortLabel, entry.group],
    description: entry.description,
    icon: 'ƒ',
  }));
}

export interface ToolSourceInput {
  id: string;
  title: string;
  hint?: string;
}

export function buildToolItems(tools: readonly ToolSourceInput[]): PaletteSourceItem[] {
  const seen = new Set<string>();
  const items: PaletteSourceItem[] = [];
  for (const tool of tools) {
    if (seen.has(tool.id)) continue;
    seen.add(tool.id);
    items.push(
      withPaletteShortcut({
        id: `tool:${tool.id}`,
        kind: 'tool',
        label: tool.title,
        category: 'Drawing tool',
        keywords: ['draw', 'drawing', 'tool'],
        ...(tool.hint ? { description: tool.hint } : {}),
        icon: '✎',
      }),
    );
  }
  return items;
}

/**
 * Drawing tools offered by the palette: id/title pairs mirroring ChartToolDock's
 * PRIMARY_DRAWING_TOOLS + ADVANCED_DRAWING_TOOLS (kept here so the palette does not import
 * ChartToolDock → ChartCanvas). Drift is locked by commandPaletteSources.test.ts.
 */
export const PALETTE_DRAWING_TOOLS: readonly ToolSourceInput[] = [
  { id: 'cursor', title: 'Cursor / Select' },
  { id: 'crosshair', title: 'Crosshair' },
  { id: 'hline', title: 'Horizontal Line' },
  { id: 'vline', title: 'Vertical Line' },
  { id: 'trendline', title: 'Trend Line' },
  { id: 'extendedLine', title: 'Extended Line' },
  { id: 'horizontalRay', title: 'Horizontal Ray' },
  { id: 'crossLine', title: 'Cross Line' },
  { id: 'infoLine', title: 'Info Line' },
  { id: 'trendAngle', title: 'Trend Angle' },
  { id: 'priceRange', title: 'Price Range' },
  { id: 'dateRange', title: 'Date Range' },
  { id: 'regressionTrend', title: 'Regression Trend' },
  { id: 'fibTimeZone', title: 'Fib Time Zone' },
  { id: 'fibCircles', title: 'Fib Circles' },
  { id: 'fibSpiral', title: 'Fib Spiral' },
  { id: 'fibArcs', title: 'Fib Speed Resistance Arcs' },
  { id: 'gannBox', title: 'Gann Box' },
  { id: 'circle', title: 'Circle' },
  { id: 'ellipse', title: 'Ellipse' },
  { id: 'forecast', title: 'Forecast' },
  { id: 'arrowMarker', title: 'Arrow Marker' },
  { id: 'arrowUp', title: 'Arrow Up' },
  { id: 'arrowDown', title: 'Arrow Down' },
  { id: 'flatChannel', title: 'Flat Top / Bottom' },
  { id: 'disjointChannel', title: 'Disjoint Channel' },
  { id: 'triangle', title: 'Triangle' },
  { id: 'rotatedRect', title: 'Rotated Rectangle' },
  { id: 'arc', title: 'Arc' },
  { id: 'andrewsPitchfork', title: "Andrews' Pitchfork" },
  { id: 'schiffPitchfork', title: 'Schiff Pitchfork' },
  { id: 'modifiedSchiffPitchfork', title: 'Modified Schiff Pitchfork' },
  { id: 'insidePitchfork', title: 'Inside Pitchfork' },
  { id: 'trendFibExtension', title: 'Trend-Based Fib Extension' },
  { id: 'fibChannel', title: 'Fibonacci Channel' },
  { id: 'fibTimeExtension', title: 'Trend-Based Fib Time' },
  { id: 'fibWedge', title: 'Fib Wedge' },
  { id: 'pitchfan', title: 'Pitchfan' },
  { id: 'longPosition', title: 'Long Position' },
  { id: 'shortPosition', title: 'Short Position' },
  { id: 'projection', title: 'Projection' },
  { id: 'xabcdPattern', title: 'XABCD Pattern' },
  { id: 'abcdPattern', title: 'ABCD Pattern' },
  { id: 'elliottImpulse', title: 'Elliott Impulse' },
  { id: 'elliottCorrection', title: 'Elliott Correction' },
  { id: 'measure', title: 'Measure' },
  { id: 'ray', title: 'Ray' },
  { id: 'arrow', title: 'Arrow' },
  { id: 'rect', title: 'Rectangle / Box' },
  { id: 'text', title: 'Text Label' },
  { id: 'channel', title: 'Parallel Channel' },
  { id: 'fib', title: 'Fibonacci Retracement' },
  { id: 'fibExtension', title: 'Fib Projection (Legacy)' },
  { id: 'fibFan', title: 'Fibonacci Fan' },
  { id: 'gann', title: 'Gann Fan' },
];

export interface ThemeSourceInput {
  id: string;
  label: string;
}

export function buildThemeItems(
  themes: readonly ThemeSourceInput[],
  systemOption: ThemeSourceInput,
): PaletteSourceItem[] {
  return [systemOption, ...themes].map((theme) => ({
    id: `theme:${theme.id}`,
    kind: 'theme',
    label: `Theme: ${theme.label}`,
    category: 'Theme',
    keywords: [theme.label, 'theme', 'appearance'],
    icon: '◐',
  }));
}

export function paletteItemSuffix(id: string): string {
  const index = id.indexOf(':');
  return index === -1 ? id : id.slice(index + 1);
}

export const PALETTE_RECENT_STORAGE_KEY = 'eod-chart.command-palette.recent.v1';
export const PALETTE_RECENT_LIMIT = 8;

/** Most-recent-first list of palette item ids, de-duplicated and capped. */
export function pushRecentPaletteId(recent: readonly string[], id: string, limit = PALETTE_RECENT_LIMIT): string[] {
  return [id, ...recent.filter((entry) => entry !== id)].slice(0, limit);
}
