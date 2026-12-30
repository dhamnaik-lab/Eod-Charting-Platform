import { afterEach, describe, expect, it, vi } from 'vitest';
import { marketHolidaysOf } from '@/engine/marketHolidays';
import type { ChartDrawing, OHLCBar } from '@/engine/types';
import type { ChartTabState } from '@/store/chartStoreTypes';
import { createBlankChartTab } from '@/features/charts/chartTabWorkspaceService';
import { loadMarketHolidays, placeDrawingsOutsideBarsAgain, resetMarketHolidays } from '../marketHolidaysService';

const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
const official = (exchange: string, date: string) => ({ exchange, date, name: 'Holiday' });
const shared = (date: string) => ({ id: 1, date, name: 'Holiday', source: 'USER' });

afterEach(() => resetMarketHolidays());

describe('the holidays of the open database', () => {
  it('are those of the cash markets and of each official calendar, for this year and the next', async () => {
    const listOfficialExchangeHolidays = vi.fn(async (year: number) => (year === 2026
      ? [official('NSE', '2026-01-26'), official('MCX', '2026-03-03')]
      : [official('NSE', '2027-01-26')]));
    expect(await loadMarketHolidays({ listMarketHolidays: async () => [shared('2026-05-01')], listOfficialExchangeHolidays }, 2026)).toBe(true);
    expect(listOfficialExchangeHolidays.mock.calls).toEqual([[2026], [2027]]);
    expect([...marketHolidaysOf('nse')!].sort()).toEqual([day('2026-01-26'), day('2026-05-01'), day('2027-01-26')]);
    expect(marketHolidaysOf('NSEINDEX')).toEqual(marketHolidaysOf('NSE'));
    expect([...marketHolidaysOf('BSE')!]).toEqual([day('2026-05-01')]);
    expect([...marketHolidaysOf('MCX')!]).toEqual([day('2026-03-03')]);
    expect(marketHolidaysOf('CRYPTO')).toBeUndefined();
    // Read again, nothing is new.
    expect(await loadMarketHolidays({ listMarketHolidays: async () => [shared('2026-05-01')], listOfficialExchangeHolidays }, 2026)).toBe(false);
  });

  it('are none when the database cannot tell, and one failed list does not lose the other', async () => {
    expect(await loadMarketHolidays(null)).toBe(false);
    expect(await loadMarketHolidays({})).toBe(false);
    const fails = () => Promise.reject(new Error('no such table'));
    expect(await loadMarketHolidays({ listMarketHolidays: fails, listOfficialExchangeHolidays: fails })).toBe(false);
    expect(await loadMarketHolidays({ listMarketHolidays: async () => [shared('2026-05-01'), shared('soon')], listOfficialExchangeHolidays: fails })).toBe(true);
    expect([...marketHolidaysOf('NSE')!]).toEqual([day('2026-05-01')]);
  });

  it('of a database that was closed meanwhile are not taken', async () => {
    let answer!: (rows: ReturnType<typeof shared>[]) => void;
    const read = loadMarketHolidays({ listMarketHolidays: () => new Promise((done) => { answer = done; }) });
    resetMarketHolidays();
    answer([shared('2026-05-01')]);
    expect(await read).toBe(false);
    expect(marketHolidaysOf('NSE')).toBeUndefined();
  });
});

describe('a point after the last bar once the holidays are known', () => {
  const at = (date: number) => new Date(2026, 0, date).getTime();
  // Monday 19 to Wednesday 21 January 2026. Monday the 26th is a holiday.
  const bars = [19, 20, 21].map((date): OHLCBar => ({ date: `2026-01-${date}`, timestamp: at(date), open: 1, high: 2, low: 0, close: 1, volume: 1 }));
  const tab = (drawings: ChartDrawing[]): ChartTabState => ({
    ...createBlankChartTab(1), instrument: { exchange: 'NSE', symbol: 'ABC' }, timeframe: 'D', rawBars: bars, displayBars: bars, drawings,
  });
  const vline = (barIndex: number, date: number) => ({
    id: `v${date}`, kind: 'vline', color: '#fff', lineWidth: 1, barIndex, anchorTimestamp: at(date),
  } as ChartDrawing);

  it('is placed again by its day', async () => {
    const before = tab([vline(1, 20), vline(6, 27)]);
    await loadMarketHolidays({ listMarketHolidays: async () => [shared('2026-01-26')] });
    const after = placeDrawingsOutsideBarsAgain(before);
    expect(after.drawings.map((drawing) => 'barIndex' in drawing && drawing.barIndex)).toEqual([1, 5]);
    expect(after.drawingScopes['NSE:ABC']).toEqual(after.drawings);
  });

  it('leaves a chart without such a point as it is', () => {
    const same = tab([vline(1, 20)]);
    expect(placeDrawingsOutsideBarsAgain(same)).toBe(same);
  });
});
