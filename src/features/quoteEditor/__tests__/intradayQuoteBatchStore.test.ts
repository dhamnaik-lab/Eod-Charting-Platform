import { describe, expect, it } from 'vitest';
import type { IntradayQuoteRow } from '@/platform';
import {
  BAR_FLAG_MANUAL,
  MICROS_PER_MINUTE,
  MICROS_PER_SECOND,
  buildIntradayBatchMutationRequest,
  createIntradayBatchState,
  discardIntradayBatchChanges,
  formatSizeByScale,
  formatUtcOffsetLabel,
  formatUtcUsToDisplayParts,
  getIntradayBatchSummary,
  getMergedStagedIntradayRows,
  intradayRowKey,
  isValidUtcOffsetMinutes,
  parseDisplayDateTimeToUtcUs,
  redoIntradayBatchChange,
  stageIntradayAddRow,
  stageIntradayCellEdit,
  stageIntradayClampKeys,
  stageIntradayInterpolateKeys,
  stageIntradayScaleKeys,
  stageIntradayToggleDeleteKeys,
  undoIntradayBatchChange,
  validateIntradayRow,
} from '../intradayQuoteBatchStore';

const OCT_1_2026_UTC_US = 1_790_812_800_000_000;

function sampleBar(overrides: Partial<IntradayQuoteRow> = {}): IntradayQuoteRow {
  return {
    timeUs: OCT_1_2026_UTC_US + 60 * MICROS_PER_MINUTE,
    displayDate: '2026-10-01',
    displayTime: '01:00:00',
    open: 100,
    high: 105,
    low: 98,
    close: 102,
    prevClose: null,
    price: null,
    volume: 1000,
    size: null,
    openInterest: 50,
    tradeCount: 12,
    sequence: null,
    side: null,
    flags: 1,
    manualFlag: false,
    ...overrides,
  };
}

function sampleTick(overrides: Partial<IntradayQuoteRow> = {}): IntradayQuoteRow {
  return {
    timeUs: OCT_1_2026_UTC_US + 123_456,
    displayDate: '2026-10-01',
    displayTime: '00:00:00.123456',
    open: null,
    high: null,
    low: null,
    close: null,
    prevClose: null,
    price: 250.25,
    volume: null,
    size: 5,
    openInterest: null,
    tradeCount: null,
    sequence: 1,
    side: 'BUY',
    flags: 1,
    manualFlag: false,
    ...overrides,
  };
}

describe('intradayQuoteBatchStore timezone & formatting helpers', () => {
  it('formats and validates 15-minute UTC offsets', () => {
    expect(formatUtcOffsetLabel(0)).toBe('UTC+00:00');
    expect(formatUtcOffsetLabel(330)).toBe('UTC+05:30');
    expect(formatUtcOffsetLabel(-300)).toBe('UTC-05:00');
    expect(isValidUtcOffsetMinutes(330)).toBe(true);
    expect(isValidUtcOffsetMinutes(-720)).toBe(true);
    expect(isValidUtcOffsetMinutes(840)).toBe(true);
    expect(isValidUtcOffsetMinutes(320)).toBe(false);
    expect(isValidUtcOffsetMinutes(900)).toBe(false);
  });

  it('converts timestamps across UTC, IST (+05:30), and negative offsets (-05:00)', () => {
    const utcParts = formatUtcUsToDisplayParts(OCT_1_2026_UTC_US + 123_456, 0, true);
    expect(utcParts).toEqual({ displayDate: '2026-10-01', displayTime: '00:00:00.123456' });

    const istParts = formatUtcUsToDisplayParts(OCT_1_2026_UTC_US + 123_456, 330, true);
    expect(istParts).toEqual({ displayDate: '2026-10-01', displayTime: '05:30:00.123456' });

    const nyParts = formatUtcUsToDisplayParts(OCT_1_2026_UTC_US, -300, false);
    expect(nyParts).toEqual({ displayDate: '2026-09-30', displayTime: '19:00:00' });

    expect(parseDisplayDateTimeToUtcUs('2026-10-01 05:30', 330, 'bars_1m')).toBe(
      OCT_1_2026_UTC_US,
    );
    expect(parseDisplayDateTimeToUtcUs('2026-10-01 05:30:05', 330, 'bars_1m')).toBeNull();
    expect(parseDisplayDateTimeToUtcUs('2026-10-01 05:30:05', 330, 'bars_1s')).toBe(
      OCT_1_2026_UTC_US + 5 * MICROS_PER_SECOND,
    );
    expect(parseDisplayDateTimeToUtcUs('2026-02-31 10:00', 0, 'bars_1m')).toBeNull();
    expect(parseDisplayDateTimeToUtcUs('2026-10-01 05:30:00.123456', 330, 'ticks')).toBe(
      OCT_1_2026_UTC_US + 123_456,
    );
  });

  it('formats sizes according to sizeScale', () => {
    expect(formatSizeByScale(1234, 1)).toBe((1234).toLocaleString());
    expect(formatSizeByScale(1.25, 1_000_000)).toBe('1.25');
    expect(formatSizeByScale(2, 1_000_000)).toBe('2');
  });
});

describe('intradayQuoteBatchStore validation & batch lifecycle', () => {
  it('validates bars_1m, bars_1s, ticks, and broker_daily rows', () => {
    expect(validateIntradayRow('bars_1m', sampleBar()).valid).toBe(true);
    expect(
      validateIntradayRow('bars_1m', sampleBar({ timeUs: OCT_1_2026_UTC_US + 5_000_000 })).valid,
    ).toBe(false);
    expect(validateIntradayRow('bars_1m', sampleBar({ high: 95 })).valid).toBe(false);
    expect(validateIntradayRow('bars_1s', sampleBar({ timeUs: OCT_1_2026_UTC_US + 1_000_000 })).valid).toBe(
      true,
    );
    expect(validateIntradayRow('ticks', sampleTick()).valid).toBe(true);
    expect(validateIntradayRow('ticks', sampleTick({ price: 0 })).valid).toBe(false);
    expect(validateIntradayRow('broker_daily', sampleBar({ displayDate: '2026-02-31' })).valid).toBe(
      false,
    );
  });

  it('stages edits, adds, deletes, undo/redo, discard, and builds requests', () => {
    const base = sampleBar();
    const key = intradayRowKey('bars_1m', base);
    let state = createIntradayBatchState('bars_1m', [base]);

    state = stageIntradayCellEdit(state, key, 'close', '104', 0);
    expect(getIntradayBatchSummary(state).editedCount).toBe(1);
    expect(getIntradayBatchSummary(state).canCommit).toBe(true);

    // Invalid edit disables commit
    state = stageIntradayCellEdit(state, key, 'high', '90', 0);
    expect(getIntradayBatchSummary(state).invalidCount).toBe(1);
    expect(getIntradayBatchSummary(state).canCommit).toBe(false);

    // Undo restores valid edit; redo reapplies invalid edit
    state = undoIntradayBatchChange(state);
    expect(getIntradayBatchSummary(state).invalidCount).toBe(0);
    state = redoIntradayBatchChange(state);
    expect(getIntradayBatchSummary(state).invalidCount).toBe(1);
    state = undoIntradayBatchChange(state);

    // Add a manual bar row
    const addedBar = sampleBar({
      timeUs: base.timeUs + MICROS_PER_MINUTE,
      displayTime: '01:01:00',
      flags: BAR_FLAG_MANUAL,
      manualFlag: true,
    });
    const added = stageIntradayAddRow(state, addedBar);
    state = added.state;
    expect(getMergedStagedIntradayRows(state)).toHaveLength(2);

    const request = buildIntradayBatchMutationRequest('NSE', 'TCS', 'bars_1m', state, false);
    expect(request.upserts).toHaveLength(2);
    expect(request.upserts.every((u) => ((u.flags ?? 0) & BAR_FLAG_MANUAL) === BAR_FLAG_MANUAL)).toBe(
      true,
    );

    // Delete base row & verify discard resets all
    state = stageIntradayToggleDeleteKeys(state, [key]);
    expect(getIntradayBatchSummary(state).deletedCount).toBe(1);
    state = discardIntradayBatchChanges(state);
    expect(getIntradayBatchSummary(state).totalDirty).toBe(0);
  });

  it('preserves sequence on tick edits and sends null on new tick inserts', () => {
    const existing = sampleTick({ sequence: 2 });
    const existingKey = intradayRowKey('ticks', existing);
    let state = createIntradayBatchState('ticks', [existing]);
    state = stageIntradayCellEdit(state, existingKey, 'price', '251.5', 0);
    const added = stageIntradayAddRow(
      state,
      sampleTick({ timeUs: existing.timeUs + MICROS_PER_SECOND, sequence: null, price: 252 }),
      's1',
    );
    state = added.state;
    const req = buildIntradayBatchMutationRequest('NSE', 'TCS', 'ticks', state, true);
    expect(req.overwriteManualBars).toBe(true);
    expect(req.upserts.find((u) => u.timeUs === existing.timeUs)?.sequence).toBe(2);
    expect(req.upserts.find((u) => u.timeUs !== existing.timeUs)?.sequence).toBeNull();
  });

  it('uses ISO date keys for broker_daily edits and deletes', () => {
    const row = sampleBar({ displayDate: '2026-10-01', displayTime: '' });
    const key = intradayRowKey('broker_daily', row);
    let state = createIntradayBatchState('broker_daily', [row]);
    state = stageIntradayToggleDeleteKeys(state, [key]);
    const req = buildIntradayBatchMutationRequest('NSE', 'TCS', 'broker_daily', state, false);
    expect(req.deletes).toEqual([{ timeUs: row.timeUs, sequence: null, date: '2026-10-01' }]);
  });

  it('supports undoable intraday scale, clamp, and interpolation while preserving BAR_FLAG_MANUAL', () => {
    const b1 = sampleBar({ timeUs: OCT_1_2026_UTC_US, open: 100, high: 102, low: 98, close: 100, volume: 100, flags: 0 });
    const b2 = sampleBar({ timeUs: OCT_1_2026_UTC_US + MICROS_PER_MINUTE, open: 200, high: 180, low: 220, close: 200, volume: 50, flags: 0 });
    const b3 = sampleBar({ timeUs: OCT_1_2026_UTC_US + 2 * MICROS_PER_MINUTE, open: 300, high: 302, low: 298, close: 300, volume: 100, flags: 0 });
    const k1 = intradayRowKey('bars_1m', b1);
    const k2 = intradayRowKey('bars_1m', b2);

    let state = createIntradayBatchState('bars_1m', [b1, b2, b3]);
    expect(stageIntradayScaleKeys(state, [k1], { priceFactor: -1, scaleVolume: true, priceScale: 100, sizeScale: 1 })).toBe(state);

    state = stageIntradayScaleKeys(state, [k1], { priceFactor: 2, scaleVolume: true, priceScale: 100, sizeScale: 1 });
    const scaled = getMergedStagedIntradayRows(state).find((r) => r.rowKey === k1)!;
    expect(scaled.close).toBe(200);
    expect(scaled.volume).toBe(50);
    expect((scaled.flags ?? 0) & BAR_FLAG_MANUAL).toBe(BAR_FLAG_MANUAL);

    state = stageIntradayClampKeys(state, [k2]);
    const clamped = getMergedStagedIntradayRows(state).find((r) => r.rowKey === k2)!;
    expect(clamped.high).toBe(220);
    expect(clamped.low).toBe(180);

    state = stageIntradayInterpolateKeys(state, [k2], 100);
    const interp = getMergedStagedIntradayRows(state).find((r) => r.rowKey === k2)!;
    expect(interp.close).toBe(250);

    state = undoIntradayBatchChange(state);
    expect(getMergedStagedIntradayRows(state).find((r) => r.rowKey === k2)!.close).toBe(200);
    state = redoIntradayBatchChange(state);
    expect(getMergedStagedIntradayRows(state).find((r) => r.rowKey === k2)!.close).toBe(250);
  });
});
