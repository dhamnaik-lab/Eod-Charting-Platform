// Which symbol the Quotations Editor shows, and how it finds a bar.
//
// Everything here is plain arithmetic on what the dialog already holds, so that
// it can be tested without a screen.

import { isValidIsoDate } from './quoteEditorGridModel';

export interface QuoteTargetKey {
  symbol: string;
  exchange: string;
}

export function sameQuoteTarget(
  left: QuoteTargetKey | null | undefined,
  right: QuoteTargetKey | null | undefined,
): boolean {
  return Boolean(
    left && right && left.symbol === right.symbol && left.exchange === right.exchange,
  );
}

/**
 * The chart symbol the editor followed last, for one opening of the editor.
 * "Follow Chart" acts when this key changes: when the chart shows another symbol.
 * A symbol chosen in the editor itself does not change it.
 */
export function followedChartKey(openRequestCount: number, chart: QuoteTargetKey): string {
  return `${openRequestCount}:${chart.exchange}:${chart.symbol}`;
}

/** The date of a chart bar. An intraday bar carries `2026-12-30T13:40:00`. */
export function isoDatePart(value: string | null | undefined): string | undefined {
  const day = (value ?? '').trim().slice(0, 10);
  return isValidIsoDate(day) ? day : undefined;
}

const MAX_JUMP_DISTANCE_US = 24 * 60 * 60 * 1_000_000;

/** The pages, counted from 0, that can still hold the time that is looked for. */
export interface TimeJumpPages {
  low: number;
  high: number;
}

export type TimeJumpStep =
  | { kind: 'row'; index: number }
  | { kind: 'page'; offset: number; pages: TimeJumpPages }
  | { kind: 'missing' };

/**
 * One step on the way to the row of a time. The rows run from the newest to the
 * oldest and only one page of them is loaded: the answer is the row, or the
 * page to load next (halving the pages that are left), or that there is none.
 *
 * A bar is found by the time it starts, so the row wanted is the first one at or
 * after that time. The row before it is taken when nothing follows.
 */
export function nextTimeJumpStep(input: {
  rows: ReadonlyArray<{ timeUs: number }>;
  pageOffset: number;
  totalCount: number;
  pageLimit: number;
  targetUs: number;
  pages?: TimeJumpPages;
}): TimeJumpStep {
  const { rows, pageOffset, totalCount, pageLimit, targetUs } = input;
  if (rows.length === 0) return { kind: 'missing' };

  const page = Math.floor(pageOffset / pageLimit);
  let low = input.pages?.low ?? 0;
  let high = input.pages?.high ?? Math.max(0, Math.ceil(totalCount / pageLimit) - 1);
  const newestUs = rows[0].timeUs;
  const oldestUs = rows[rows.length - 1].timeUs;
  if (targetUs > newestUs) high = Math.min(high, page - 1);
  else if (targetUs < oldestUs) low = Math.max(low, page + 1);
  else low = high + 1;
  if (low <= high) {
    const next = Math.floor((low + high) / 2);
    return { kind: 'page', offset: next * pageLimit, pages: { low, high } };
  }

  let index = -1;
  for (let i = 0; i < rows.length && rows[i].timeUs >= targetUs; i += 1) index = i;
  if (index < 0) index = 0;
  return Math.abs(rows[index].timeUs - targetUs) <= MAX_JUMP_DISTANCE_US
    ? { kind: 'row', index }
    : { kind: 'missing' };
}
