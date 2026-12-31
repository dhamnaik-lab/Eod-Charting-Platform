// H-21: the drawings of each symbol, kept in the database beside the charts.
//
// Every drawing the user makes in a price pane is kept here under its symbol until the user deletes it.
// So the drawings of a chart that was closed are not lost: the next chart that is opened on the symbol
// gets them. With "Same drawings on all charts of a symbol" on, all charts of a symbol show this one
// list, and a change on one of them is made on the others too.
//
// The charts keep their own copy, as before. This list is a second place, never the only one. When it
// cannot be read, the charts have their own drawings only, and the saved text is left as it is.

import type { ChartDrawing, ChartDrawingScopes } from '@/engine/types';
import { drawingsForChartPrices } from '@/features/charts/chartDrawingPrices';
import { drawingOnPlainPrices, isInPricePane } from '@/features/charts/drawingPriceBasis';
import { getDrawingScopeKey, setScopedDrawings } from '@/features/charts/drawingScopeService';
import { drawingRemapOptionsForExchange, remapDrawingsAcrossTimeframe } from '@/features/charts/drawingTimeframeAnchorService';
import { renewDrawingIds } from '@/features/drawings/drawingIds';
import type { ChartTabState } from '@/store/chartStoreTypes';

type DrawingHolder = Pick<ChartTabState, 'instrument' | 'drawings'> & { drawingScopes?: ChartDrawingScopes };

let lists: ReadonlyMap<string, readonly ChartDrawing[]> = new Map();
/** What this version cannot draw, by symbol. It is saved again as it was: a newer version may know it. */
let unread: ReadonlyMap<string, readonly unknown[]> = new Map();
/** Symbols that go by a newer name now, by the older one. An older layout still has the older one. */
let renamed: ReadonlyMap<string, string> = new Map();
/** The database the lists were read from. Null: not read, and then nothing is kept or given out. */
let databasePath: string | null = null;
let isShared: () => boolean = () => false;
let openCharts: () => readonly ChartTabState[] = () => [];
/** Drawings given to a chart whose new state is not in the store yet. */
let givenOut: { charts: readonly ChartTabState[]; ids: Set<string> } | null = null;
/** The ids of drawings with an alert. Such a drawing never goes as the double of another. */
let withAlert: ReadonlySet<string> = new Set();
let savedText: { lists: typeof lists; renamed: typeof renamed; shared: boolean; text: string } | null = null;

/** Tells this module which charts are open and whether the switch is on. The chart store calls it once. */
export function connectSymbolDrawings(deps: { isShared: () => boolean; openCharts: () => readonly ChartTabState[] }): void {
  isShared = deps.isShared;
  openCharts = deps.openCharts;
}

export function setDrawingsWithAlert(ids: readonly string[]): void {
  withAlert = new Set(ids);
}

/** True when all charts of a symbol show the same drawings. */
export function areDrawingsShared(): boolean {
  return databasePath !== null && isShared();
}

// --- reading and writing ----------------------------------------------------------------------

/**
 * Takes the saved text of a database, null when it has none yet, and returns the charts of its layout
 * with their drawings. Throws when the text cannot be read; the module is then closed.
 */
export function openSymbolDrawings(
  path: string,
  text: string | null,
  readDrawing: (item: unknown) => ChartDrawing | null,
  tabs: readonly ChartTabState[],
  activeTabId: string,
): ChartTabState[] {
  closeSymbolDrawings();
  const saved = text === null ? { version: 1, shared: false, symbols: {} } : JSON.parse(text) as Record<string, unknown> | null;
  if (saved?.version !== 1 || typeof saved.symbols !== 'object' || saved.symbols === null) throw new Error('Unknown form of the saved drawings.');
  const symbols = Object.entries(saved.symbols).map(([key, items]) => [key, Array.isArray(items) ? items as unknown[] : []] as const);
  lists = new Map(symbols.map(([key, items]) => [key, items.flatMap((item) => readDrawing(item) ?? [])]));
  unread = new Map(symbols.map(([key, items]) => [key, items.filter((item) => readDrawing(item) === null)] as const).filter(([, items]) => items.length > 0));
  renamed = new Map(Object.entries(saved.renamed ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  databasePath = path;

  // The switch is one for all databases, so it can have been changed while another one was open.
  if (isShared()) {
    if (saved.shared !== true) return shareDrawingsOfCharts(tabs, activeTabId);
    keepNewerOfCharts(tabs, activeTabId);
    return tabs.map(withSharedDrawings);
  }
  if (saved.shared === true) return separateDrawingsOfCharts(tabs, activeTabId);
  keepNewerOfCharts(tabs, activeTabId);
  return [...tabs];
}

/** No database, or one whose drawings cannot be read: the charts then have only their own. */
export function closeSymbolDrawings(): void {
  lists = new Map();
  unread = new Map();
  renamed = new Map();
  databasePath = null;
  givenOut = null;
}

/** The text of a database without drawings, so that opening one alone writes nothing. */
export function emptySymbolDrawingsText(): string {
  return JSON.stringify({ version: 1, shared: isShared(), symbols: {} });
}

export function symbolDrawingsPath(): string | null {
  return databasePath;
}

/** The text to save, always the same for the same drawings. */
export function symbolDrawingsText(): string {
  const shared = isShared();
  if (savedText?.lists !== lists || savedText.renamed !== renamed || savedText.shared !== shared) {
    const keys = [...new Set([...lists.keys(), ...unread.keys()])].sort();
    const symbols = Object.fromEntries(keys.map((key) => [key, [...drawingsOfSymbol(key), ...(unread.get(key) ?? [])]]));
    const names = renamed.size > 0 ? { renamed: Object.fromEntries(renamed) } : {};
    savedText = { lists, renamed, shared, text: JSON.stringify({ version: 1, shared, ...names, symbols }) };
  }
  return savedText.text;
}

export function drawingsOfSymbol(key: string): readonly ChartDrawing[] {
  return lists.get(key) ?? [];
}

function setList(key: string, drawings: readonly ChartDrawing[]): void {
  lists = new Map(lists).set(key, drawings);
}

/** The name of a symbol in the lists. */
function keyOf(instrument: ChartTabState['instrument']): string | null {
  const key = getDrawingScopeKey(instrument);
  return key && (renamed.get(key) ?? key);
}

/** The database gave the bars of `newKey` for `oldKey`: the symbol has a new name, and its drawings go with it. */
export function followSymbolName(oldKey: string | null, newKey: string | null): void {
  if (databasePath === null || !oldKey || !newKey || oldKey === newKey || renamed.get(oldKey) === newKey) return;
  const names = new Map([...renamed].map(([older, newer]) => [older, newer === oldKey ? newKey : newer]));
  names.delete(newKey);
  renamed = names.set(oldKey, newKey);
  const old = drawingsOfSymbol(oldKey);
  if (old.length > 0 || lists.has(newKey)) keepList(newKey, old);
  const next = new Map(lists);
  next.delete(oldKey);
  lists = next;
}

// --- keeping ----------------------------------------------------------------------------------

/** Every list of drawings of a chart, by symbol. */
function ownLists(holder: DrawingHolder): Array<[string, readonly ChartDrawing[]]> {
  const shownKey = getDrawingScopeKey(holder.instrument);
  return [
    ...(shownKey ? [[shownKey, holder.drawings] as [string, readonly ChartDrawing[]]] : []),
    ...Object.entries(holder.drawingScopes ?? {}).filter(([key]) => key !== shownKey),
  ].map(([key, drawings]) => [renamed.get(key) ?? key, drawings]);
}

/** The charts saved in the sheets of a chart, without the sheet that is shown: its saved copy is an old one. */
function chartsOnSheets(tab: ChartTabState): DrawingHolder[] {
  return (tab.sheets ?? []).filter((sheet) => sheet.id !== tab.activeSheetId).flatMap((sheet) => sheet.workspace.chartTabs);
}

/** True when each point has a time, so that it finds its place on the bars of any chart. Older drawings can lack it. */
function hasTimes(drawing: ChartDrawing): boolean {
  if ('anchors' in drawing) return drawing.anchors.every(({ timestamp }) => timestamp !== undefined);
  if ('startIndex' in drawing) return drawing.startTimestamp !== undefined && drawing.endTimestamp !== undefined;
  return !('barIndex' in drawing) || drawing.anchorTimestamp !== undefined;
}

/** Drawings of this chart with a time on each point, once it has bars. */
function withTimes(tab: ChartTabState, drawings: readonly ChartDrawing[]): readonly ChartDrawing[] {
  if (drawings.every(hasTimes)) return drawings;
  return remapDrawingsAcrossTimeframe(drawings, tab.displayBars, tab.displayBars, drawingRemapOptionsForExchange(tab.instrument?.exchange, tab.timeframe));
}

/**
 * Keeps the drawings that are not in the lists yet, or that know more now than when they came in: the
 * times of their points, or on which prices they were set. With `isNewer` these drawings also replace
 * those with the same id.
 */
function keepList(key: string, drawings: readonly ChartDrawing[], isNewer = false): void {
  const kept = drawingsOfSymbol(key);
  const places = new Map(kept.map((drawing, index) => [drawing.id, index]));
  const next = [...kept];
  let hasChanged = false;
  for (const drawing of drawings) {
    if (!isInPricePane(drawing)) continue;
    const place = places.get(drawing.id);
    const old = place === undefined ? undefined : next[place]!;
    const knowsMore = old && ((hasTimes(drawing) && !hasTimes(old)) || (drawing.priceBasis && !old.priceBasis));
    const knowsLess = old?.priceBasis && !drawing.priceBasis;
    if (old && !knowsMore && (!isNewer || knowsLess)) continue;
    if (place === undefined) places.set(drawing.id, next.push(drawing) - 1);
    else next[place] = drawing;
    hasChanged = true;
  }
  if (hasChanged) setList(key, next);
}

export function keepDrawingsOfCharts(tabs: readonly ChartTabState[], isNewer = false): void {
  if (databasePath === null) return;
  for (const tab of tabs) {
    for (const [key, drawings] of ownLists(tab)) keepList(key, drawings === tab.drawings ? withTimes(tab, drawings) : drawings, isNewer);
    // While the charts share their drawings, a sheet that is not shown can still have one that was deleted since.
    if (!isShared()) chartsOnSheets(tab).flatMap(ownLists).forEach(([key, drawings]) => keepList(key, drawings));
  }
}

/** At the start: the charts were saved with the lists or after them, perhaps by an older version without lists. */
function keepNewerOfCharts(tabs: readonly ChartTabState[], activeTabId: string): void {
  keepDrawingsOfCharts([...tabs].sort((a, b) => Number(a.id === activeTabId) - Number(b.id === activeTabId)), true);
}

/** What a drawing looks like, without its id, on plain prices, and without the bar numbers, which are others on each chart. */
function lookOf(drawing: ChartDrawing): string {
  return JSON.stringify(drawingOnPlainPrices(drawing), (key, value: unknown) =>
    (['id', 'barIndex', 'startIndex', 'endIndex', 'offLoadedBars'].includes(key) || key.endsWith('enkoAnchor') ? undefined : value));
}

/** The ids of all drawings of these charts and their sheets. */
function idsOnCharts(tabs: readonly ChartTabState[]): Set<string> {
  const ids = new Set<string>();
  for (const tab of tabs) {
    for (const holder of [tab, ...chartsOnSheets(tab)]) {
      for (const drawings of [holder.drawings, ...Object.values(holder.drawingScopes ?? {})]) drawings.forEach(({ id }) => ids.add(id));
    }
  }
  return ids;
}

/** The list in the order of the chart. A drawing the chart does not show stays at its place. */
function inOrderOf(drawings: readonly ChartDrawing[], order: readonly ChartDrawing[]): ChartDrawing[] {
  const places = new Map(order.map(({ id }, index) => [id, index]));
  const shown = drawings.filter(({ id }) => places.has(id)).sort((a, b) => places.get(a.id)! - places.get(b.id)!);
  let next = 0;
  return drawings.map((drawing) => (places.has(drawing.id) ? shown[next++]! : drawing));
}

/** The chart without these drawings on its other sheets. The same chart when they have none. */
function withoutOnSheets(tab: ChartTabState, ids: ReadonlySet<string>): ChartTabState {
  if (!chartsOnSheets(tab).some((chart) => ownLists(chart).some(([, drawings]) => drawings.some(({ id }) => ids.has(id))))) return tab;
  const without = (drawings: ChartDrawing[]) => drawings.filter(({ id }) => !ids.has(id));
  return {
    ...tab,
    sheets: tab.sheets.map((sheet) => ({
      ...sheet,
      workspace: {
        ...sheet.workspace,
        chartTabs: sheet.workspace.chartTabs.map((chart) => ({
          ...chart,
          drawings: without(chart.drawings),
          ...(chart.drawingScopes
            ? { drawingScopes: Object.fromEntries(Object.entries(chart.drawingScopes).map(([key, drawings]) => [key, without(drawings)])) }
            : {}),
        })),
      },
    })),
  };
}

/**
 * After charts were closed: what only they have stays in the lists, but not a drawing that is there
 * already, such as one of a copied chart that was never changed.
 */
export function keepDrawingsOfClosed(closed: readonly ChartTabState[], open: readonly ChartTabState[]): void {
  if (databasePath === null || isShared()) return;
  keepDrawingsOfCharts([...open, ...closed]);
  const stay = idsOnCharts(open);
  const go = idsOnCharts(closed);
  const canGo = ({ id }: ChartDrawing) => go.has(id) && !stay.has(id) && !withAlert.has(id);
  for (const key of new Set(closed.flatMap((tab) => [tab, ...chartsOnSheets(tab)]).flatMap(ownLists).map(([ownKey]) => ownKey))) {
    const kept = drawingsOfSymbol(key);
    const looks = new Set(kept.filter((drawing) => !canGo(drawing)).map(lookOf));
    const next = kept.filter((drawing) => {
      if (!canGo(drawing)) return true;
      const look = lookOf(drawing);
      if (looks.has(look)) return false;
      looks.add(look);
      return true;
    });
    if (next.length < kept.length) setList(key, next);
  }
}

/**
 * Follows a change that the user made on a chart, also with Undo. Returns the charts: with the switch
 * on, the others of the symbol have the change too. The same list when none of them changed.
 */
export function followDrawingChange(before: ChartTabState, after: ChartTabState, tabs: readonly ChartTabState[]): readonly ChartTabState[] {
  const key = keyOf(after.instrument);
  if (databasePath === null || key === null || key !== keyOf(before.instrument)) return tabs;
  const earlier = new Map(before.drawings.map((drawing) => [drawing.id, drawing]));
  const later = new Set(after.drawings.map(({ id }) => id));
  const changed = after.drawings.filter((drawing) => isInPricePane(drawing) && earlier.get(drawing.id) !== drawing);
  const goneIds = new Set(before.drawings.filter((drawing) => isInPricePane(drawing) && !later.has(drawing.id)).map(({ id }) => id));
  const timed = new Map(withTimes(after, changed).map((drawing) => [drawing.id, drawing]));
  const kept = drawingsOfSymbol(key).filter(({ id }) => !goneIds.has(id));
  const keptIds = new Set(kept.map(({ id }) => id));
  setList(key, inOrderOf(
    [...kept.map((drawing) => timed.get(drawing.id) ?? drawing), ...[...timed.values()].filter(({ id }) => !keptIds.has(id))],
    after.drawings,
  ));
  if (!isShared()) return tabs;

  const shared = tabs.map((tab) => {
    const known = goneIds.size > 0 ? withoutOnSheets(tab, goneIds) : tab;
    return tab.id === after.id ? known : withSymbolDrawings(known, key);
  });
  return shared.some((tab, index) => tab !== tabs[index]) ? shared : tabs;
}

// --- giving -----------------------------------------------------------------------------------

/** One of each look; the first, or the one with an alert. */
function withoutDoubles(drawings: readonly ChartDrawing[]): ChartDrawing[] {
  const looks = new Set(drawings.filter(({ id }) => withAlert.has(id)).map(lookOf));
  return drawings.filter((drawing) => {
    if (withAlert.has(drawing.id)) return true;
    const look = lookOf(drawing);
    if (looks.has(look)) return false;
    looks.add(look);
    return true;
  });
}

/**
 * The drawings a chart shows for a symbol. `own` are those it has; undefined when it never had the symbol.
 * With the switch on, the list of the symbol. With it off, its own ones; a chart that never had the
 * symbol gets those that are on no open chart.
 */
export function drawingsForChart(symbolKey: string, own: readonly ChartDrawing[] | undefined): ChartDrawing[] {
  if (databasePath === null) return [...(own ?? [])];
  const key = renamed.get(symbolKey) ?? symbolKey;
  if (isShared()) {
    return lists.has(key) ? [...drawingsOfSymbol(key), ...(own ?? []).filter((drawing) => !isInPricePane(drawing))] : [...(own ?? [])];
  }
  if (own !== undefined) return [...own];

  const charts = openCharts();
  if (givenOut?.charts !== charts) givenOut = { charts, ids: new Set() };
  const { ids } = givenOut;
  const shownIds = idsOnCharts(charts);
  const free = withoutDoubles(drawingsOfSymbol(key).filter(({ id }) => !shownIds.has(id) && !ids.has(id)));
  free.forEach(({ id }) => ids.add(id));
  return free;
}

/** The chart with the list of a symbol, whether it shows the symbol now or showed it before. The same chart when nothing changes. */
function withSymbolDrawings(tab: ChartTabState, key: string): ChartTabState {
  if (!lists.has(key)) return tab;
  if (keyOf(tab.instrument) !== key) {
    const isOfSymbol = (own: string) => (renamed.get(own) ?? own) === key;
    const scopes = Object.entries(tab.drawingScopes ?? {});
    if (!scopes.some(([own]) => isOfSymbol(own))) return tab;
    return {
      ...tab,
      drawingScopes: Object.fromEntries(scopes.map(([own, drawings]) => [own, isOfSymbol(own) ? drawingsForChart(key, drawings) : drawings])),
    };
  }
  const list = drawingsForChart(key, tab.drawings);
  // They come from other bars and perhaps another time frame. Without bars, the read of them puts them in place.
  const drawings = tab.displayBars.length > 0
    ? drawingsForChartPrices(tab, remapDrawingsAcrossTimeframe(
        list, tab.displayBars, tab.displayBars, drawingRemapOptionsForExchange(tab.instrument?.exchange, tab.timeframe),
      ))
    : list;
  if (JSON.stringify(drawings) === JSON.stringify(tab.drawings)) return tab;
  const isGone = tab.drawings.some(({ id }) => id === tab.selectedDrawingId) && !drawings.some(({ id }) => id === tab.selectedDrawingId);
  return {
    ...tab,
    drawings,
    drawingScopes: setScopedDrawings(tab.drawingScopes, tab.instrument, drawings),
    ...(isGone ? { selectedDrawingId: null } : {}),
  };
}

/** A chart from a sheet or from the closed charts: with the switch on it shows the lists of its symbols. */
export function withSharedDrawings(tab: ChartTabState): ChartTabState {
  if (!areDrawingsShared()) return tab;
  return ownLists(tab).reduce((chart, [key]) => withSymbolDrawings(chart, key), tab);
}

/**
 * The switch was turned on: each symbol gets one list, with the drawings of all its charts and their
 * sheets, and every chart shows it. The same drawing on two charts, from a copied chart, becomes one.
 */
export function shareDrawingsOfCharts(tabs: readonly ChartTabState[], activeTabId: string): ChartTabState[] {
  if (databasePath === null) return [...tabs];
  keepNewerOfCharts(tabs, activeTabId);
  const onSheets = tabs.flatMap(chartsOnSheets).flatMap(ownLists);
  onSheets.forEach(([key, drawings]) => keepList(key, drawings));
  const shownIds = idsOnCharts(tabs);
  for (const key of new Set([...tabs.flatMap(ownLists), ...onSheets].map(([ownKey]) => ownKey))) {
    const kept = drawingsOfSymbol(key);
    // The one that is on a chart stays: it can be selected, and the steps of Undo know it.
    const single = new Set(withoutDoubles([...kept].sort((a, b) => Number(shownIds.has(b.id)) - Number(shownIds.has(a.id)))).map(({ id }) => id));
    if (single.size < kept.length) setList(key, kept.filter(({ id }) => single.has(id)));
  }
  return tabs.map(withSharedDrawings);
}

/** The holder with new ids for its drawings that are in `taken`. The ids it has then are added to `taken`. */
function withFreeIds<T extends DrawingHolder & { selectedDrawingId?: string | null }>(holder: T, taken: Set<string>): T {
  const own = ownLists(holder).flatMap(([, drawings]) => drawings);
  const newIds = new Map(own.filter(({ id }) => taken.has(id)).map(({ id }) => [id, crypto.randomUUID() as string]));
  own.forEach(({ id }) => taken.add(newIds.get(id) ?? id));
  return newIds.size === 0 ? holder : renewDrawingIds(holder, ({ id }) => newIds.get(id) ?? id, false);
}

/** The same for a chart with its sheets, which have drawings of their own. */
function withFreeIdsOnChart(tab: ChartTabState, taken: Set<string>): ChartTabState {
  const shown = withFreeIds(tab, taken);
  const sheets = (tab.sheets ?? []).map((sheet) => {
    if (sheet.id === tab.activeSheetId) return sheet;
    const chartTabs = sheet.workspace.chartTabs.map((chart) => withFreeIds(chart, taken));
    return chartTabs.every((chart, index) => chart === sheet.workspace.chartTabs[index]) ? sheet : { ...sheet, workspace: { ...sheet.workspace, chartTabs } };
  });
  return {
    ...shown,
    // The steps know the drawings by their old ids.
    ...(shown === tab ? {} : { history: undefined }),
    ...(sheets.some((sheet, index) => sheet !== tab.sheets[index]) ? { sheets } : {}),
  };
}

/**
 * The switch was turned off: each chart keeps what it shows. A drawing on several charts gets an id of its
 * own on all but one of them, so that a move on one chart does not move the alert of another.
 */
export function separateDrawingsOfCharts(tabs: readonly ChartTabState[], firstTabId: string): ChartTabState[] {
  const taken = new Set<string>();
  const inTurn = [...tabs].sort((a, b) => Number(b.id === firstTabId) - Number(a.id === firstTabId));
  const separate = new Map(inTurn.map((tab) => [tab.id, withFreeIdsOnChart(tab, taken)]));
  // Undo on one of them can bring back a drawing that Undo on another one knows as well.
  const shares = (tab: ChartTabState) => tab.id !== inTurn[0]?.id
    && tabs.some((other) => other !== tab && keyOf(other.instrument) === keyOf(tab.instrument));
  const result = tabs.map((tab) => (shares(tab) ? { ...separate.get(tab.id)!, history: undefined } : separate.get(tab.id)!));
  keepDrawingsOfCharts(result);
  return result;
}

/** Charts that came back after they were closed. Another chart can have got their drawings since. */
export function withDrawingsOfReopened(tabs: readonly ChartTabState[], reopenedIds: readonly string[]): ChartTabState[] {
  if (databasePath === null) return [...tabs];
  if (isShared()) return tabs.map((tab) => (reopenedIds.includes(tab.id) ? withSharedDrawings(tab) : tab));
  const others = tabs.filter(({ id }) => !reopenedIds.includes(id));
  // Undo on one of them can bring back a drawing that was deleted since.
  const inSteps = others.flatMap(({ history }) => [...(history?.done ?? []), ...(history?.undone ?? [])])
    .flatMap((step) => ('changes' in step ? step.changes.map(({ id }) => id) : []));
  const taken = new Set([...idsOnCharts(others), ...inSteps]);
  return tabs.map((tab) => (reopenedIds.includes(tab.id) ? withFreeIdsOnChart(tab, taken) : tab));
}

/** The charts of a layout that was loaded in place of the open ones. Its drawings count, not later ones with the same id. */
export function withDrawingsOfLayout(tabs: readonly ChartTabState[], activeTabId: string): ChartTabState[] {
  if (databasePath === null) return [...tabs];
  if (isShared()) return shareDrawingsOfCharts(tabs, activeTabId);
  // It can have been saved while the charts shared their drawings.
  const own = separateDrawingsOfCharts(tabs, activeTabId);
  keepNewerOfCharts(own, activeTabId);
  return own;
}
