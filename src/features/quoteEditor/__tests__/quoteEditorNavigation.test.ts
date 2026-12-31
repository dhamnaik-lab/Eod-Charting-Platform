import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  followedChartKey,
  isoDatePart,
  nextTimeJumpStep,
  sameQuoteTarget,
  type TimeJumpPages,
} from '../quoteEditorNavigation';

describe('sameQuoteTarget', () => {
  it('is true only for the same symbol on the same exchange', () => {
    const tcs = { symbol: 'TCS', exchange: 'NSE' };
    expect(sameQuoteTarget(tcs, { symbol: 'TCS', exchange: 'NSE' })).toBe(true);
    expect(sameQuoteTarget(tcs, { symbol: 'TCS', exchange: 'BSE' })).toBe(false);
    expect(sameQuoteTarget(tcs, null)).toBe(false);
    expect(sameQuoteTarget(null, null)).toBe(false);
  });
});

describe('followedChartKey', () => {
  it('changes with the chart symbol and with a new opening, and with nothing else', () => {
    const chart = { symbol: 'TCS', exchange: 'NSE' };
    expect(followedChartKey(1, chart)).toBe(followedChartKey(1, { ...chart }));
    expect(followedChartKey(1, chart)).not.toBe(followedChartKey(2, chart));
    expect(followedChartKey(1, chart)).not.toBe(followedChartKey(1, { ...chart, exchange: 'BSE' }));
  });
});

describe('isoDatePart', () => {
  it('takes the date of an intraday bar and refuses anything else', () => {
    expect(isoDatePart('2026-12-30T13:40:00')).toBe('2026-12-30');
    expect(isoDatePart('2026-12-30')).toBe('2026-12-30');
    expect(isoDatePart('today')).toBeUndefined();
    expect(isoDatePart(null)).toBeUndefined();
  });
});

describe('nextTimeJumpStep', () => {
  const minute = 60_000_000;
  // 10,500 one-minute rows from the newest to the oldest, 2,000 a page.
  const all = Array.from({ length: 10_500 }, (_, i) => ({ timeUs: (20_000 - i) * minute }));
  const pageLimit = 2_000;

  function jump(targetUs: number, rows = all) {
    let pageOffset = 0;
    let pages: TimeJumpPages | undefined;
    for (let loads = 1; loads <= 10; loads += 1) {
      const loaded = rows.slice(pageOffset, pageOffset + pageLimit);
      const step = nextTimeJumpStep({
        rows: loaded, pageOffset, totalCount: rows.length, pageLimit, targetUs, pages,
      });
      if (step.kind === 'page') {
        pageOffset = step.offset;
        pages = step.pages;
        continue;
      }
      return { loads, timeUs: step.kind === 'row' ? loaded[step.index].timeUs : null };
    }
    throw new Error('did not end');
  }

  it('finds a bar on every page, the first and last rows included', () => {
    for (const i of [0, 1, 1_999, 2_000, 5_123, 9_999, 10_000, 10_499]) {
      const found = jump(all[i].timeUs);
      expect(found.timeUs).toBe(all[i].timeUs);
      expect(found.loads).toBeLessThanOrEqual(4);
    }
  });

  it('takes the first row after a time that has none', () => {
    const gap = all.filter((row) => row.timeUs !== all[300].timeUs);
    expect(jump(all[300].timeUs, gap).timeUs).toBe(all[299].timeUs);
  });

  it('takes the first of several ticks of one time', () => {
    const ticks = [{ timeUs: 30 }, { timeUs: 20 }, { timeUs: 20 }, { timeUs: 10 }];
    expect(
      nextTimeJumpStep({ rows: ticks, pageOffset: 0, totalCount: 4, pageLimit, targetUs: 20 }),
    ).toEqual({ kind: 'row', index: 2 });
  });

  it('finds nothing in an empty grid or more than a day away', () => {
    expect(
      nextTimeJumpStep({ rows: [], pageOffset: 0, totalCount: 0, pageLimit, targetUs: 1 }),
    ).toEqual({ kind: 'missing' });
    expect(jump(all[0].timeUs + 2 * 1_440 * minute).timeUs).toBeNull();
  });
});

describe('typing in an intraday cell', () => {
  it('selects the text when a cell opens, not after every character', () => {
    // There is no DOM in this suite, so the effect itself is read.
    const source = readFileSync(
      resolve(__dirname, '../IntradayQuoteWorkbench.tsx'),
      'utf8',
    ).replace(/\r\n/g, '\n');
    const effect = source.slice(source.indexOf('inlineInputRef.current.select();'));
    expect(effect.slice(0, effect.indexOf(']);') + 3)).toContain(
      '}, [editingCell?.rowKey, editingCell?.field]);',
    );
  });
});
