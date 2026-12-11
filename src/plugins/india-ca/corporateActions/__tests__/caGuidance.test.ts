import { expect, it } from 'vitest';
import { describeCollection, queueHint, reviewedEvents } from '../workspace/caGuidance';
import type { ClassicActionRow } from '../workspace/corporateActionClassicModel';

it('prioritizes missing database, validation and deferred-only guidance', () => {
  expect(queueHint(false, false, 0, 0)).toContain('Open a database');
  expect(queueHint(true, false, 2, 2)).toContain('all outstanding dates');
  expect(queueHint(true, true, 2, 2)).toContain('dividends are deferred');
  expect(queueHint(true, true, 0, 0)).toContain('No pending');
});

it('distinguishes collection, warnings, partial coverage and row errors', () => {
  const ok = { requestedDays: 5, cachedDays: 2, fetchedDays: 3, rowsUnresolved: 1, rowsError: 0, errors: [] };
  expect(describeCollection(ok)).toContain('Collected');
  expect(describeCollection({ ...ok, errors: ['Identity unavailable'] })).toContain('Check warnings');
  expect(describeCollection({ ...ok, fetchedDays: 2 })).toContain('Incomplete');
  expect(describeCollection({ ...ok, rowsError: 1 })).toContain('Incomplete');
});

it('groups only confirmed components and never adds a filtered companion', () => {
  const rows = ['SPLIT', 'BONUS'].map((actionType, id) => ({
    record: { id, actionType, symbol: 'ABC', isin: 'INE000000001', exchange: 'NSE', exDate: '2026-10-01',
      parseStatus: 'PARSED', evidenceCount: 1, purposeRaw: 'Split and bonus' },
    ready: true, category: 'ready', status: 'Ready', terms: actionType,
  } as ClassicActionRow));
  const pair = reviewedEvents(rows, [0, 1]);
  expect(pair).toHaveLength(1);
  expect(pair[0].rows.map(row => row.record.id)).toEqual([0, 1]);
  expect(reviewedEvents(rows, [1])[0].rows).toEqual([rows[1]]);
  expect(reviewedEvents(rows, [])).toEqual([]);
});
