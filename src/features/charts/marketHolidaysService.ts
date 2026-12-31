import { setMarketHolidays } from '@/engine/marketHolidays';
import type { DesktopApi } from '@/platform';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { drawingRemapOptionsForExchange, remapDrawingsAcrossTimeframe } from '@/features/charts/drawingTimeframeAnchorService';
import { setScopedDrawings } from '@/features/charts/drawingScopeService';

// Reads the holidays that the open database holds, for the places after the last bar of a chart.
// The list of Market Holidays is that of the NSE and BSE cash markets. The official calendars are
// per exchange. A database without them, or without the plugin, only leaves out the weekends.

type HolidayApi = Partial<Pick<DesktopApi, 'listMarketHolidays' | 'listOfficialExchangeHolidays'>>;

/** The exchange names whose days are those of each cash market: its shares, indices, futures and options. */
const CASH_MARKETS = [['NSE', 'NSE_INDEX', 'NSEINDEX', 'NFO'], ['BSE', 'BSE_INDEX', 'BSEINDEX', 'BFO']] as const;

/** The holidays that are in use, to tell whether a read brought others. */
let inUse = '';

/** Counts reads, so that an answer for a database that was closed meanwhile is dropped. */
let readCount = 0;

const dayNumber = (date: string) => Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / 86_400_000;

async function rowsOf<T>(read: (() => Promise<T[]>) | undefined): Promise<T[]> {
  try {
    return (await read?.()) ?? [];
  } catch {
    return [];
  }
}

const changeListeners = new Set<() => void>();

/** Registers a listener for "holidays were added, removed or fetched in the app". The returned function removes it. */
export function onMarketHolidaysChanged(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

export function notifyMarketHolidaysChanged(): void {
  for (const listener of [...changeListeners]) listener();
}

/** Forgets the holidays of a database that was closed. */
export function resetMarketHolidays(): void {
  readCount += 1;
  inUse = '';
  setMarketHolidays(new Map());
}

/** Reads the holidays of the open database. True when they are other ones than before. Never rejects. */
export async function loadMarketHolidays(api: HolidayApi | null, year = new Date().getFullYear()): Promise<boolean> {
  if (!api) return false;
  readCount += 1;
  const read = readCount;
  const official = (of: number) => rowsOf(api.listOfficialExchangeHolidays && (() => api.listOfficialExchangeHolidays!(of)));
  // Last year's too: a drawing can begin before the loaded bars.
  const [shared, ...years] = await Promise.all([
    rowsOf(api.listMarketHolidays && (() => api.listMarketHolidays!())),
    official(year - 1),
    official(year),
    official(year + 1),
  ]);
  if (read !== readCount) return false;

  const days = new Map<string, Set<number>>();
  const add = (exchange: string, date: string) => {
    const day = dayNumber(date);
    if (!Number.isFinite(day)) return;
    const known = days.get(exchange);
    if (known) known.add(day);
    else days.set(exchange, new Set([day]));
  };
  for (const { exchange, date } of years.flat()) {
    const market = CASH_MARKETS.find(([name]) => name === exchange.trim().toUpperCase());
    for (const name of market ?? [exchange]) add(name, date);
  }
  for (const { date } of shared) for (const name of CASH_MARKETS.flat()) add(name, date);

  const found = [...days].map(([exchange, held]) => `${exchange}:${[...held].sort().join()}`).sort().join();
  if (found === inUse) return false;
  inUse = found;
  setMarketHolidays(days);
  return true;
}

function barNumbersOf(drawing: ChartTabState['drawings'][number]): number[] {
  if ('anchors' in drawing) return drawing.anchors.map((anchor) => anchor.barIndex);
  if ('startIndex' in drawing) return [drawing.startIndex, drawing.endIndex];
  return 'barIndex' in drawing ? [drawing.barIndex] : [];
}

/** The drawings with a point outside the bars, placed again by its time. A tab without one is returned as it is. */
export function placeDrawingsOutsideBarsAgain(tab: ChartTabState): ChartTabState {
  const { displayBars, instrument } = tab;
  const isOutside = (index: number) => index < 0 || index >= displayBars.length;
  if (!displayBars.length || !tab.drawings.some((drawing) => barNumbersOf(drawing).some(isOutside))) return tab;
  const drawings = remapDrawingsAcrossTimeframe(
    tab.drawings,
    displayBars,
    displayBars,
    drawingRemapOptionsForExchange(instrument?.exchange, tab.timeframe),
  );
  return { ...tab, drawings, drawingScopes: setScopedDrawings(tab.drawingScopes, instrument, drawings) };
}
