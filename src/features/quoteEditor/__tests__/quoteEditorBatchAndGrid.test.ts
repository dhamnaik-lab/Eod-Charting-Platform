import { describe, expect, it } from 'vitest';
import type { EodQuoteRow } from '@/platform';

import {
  clampOhlcBounds,
  computeDateRangeForPreset,
  computePctChange,
  decimalsFromScale,
  formatPctChange,
  formatPriceByScale,
  parseEodRowsFromTsv,
  serializeEodRowsToTsv,
  validateEodRow,
} from '../quoteEditorGridModel';
import {
  buildBatchMutationRequest,
  createQuoteBatchState,
  discardBatchChanges,
  getBatchSummary,
  getMergedStagedRows,
  redoBatchChange,
  stageAddRow,
  stageCellEdit,
  stageClampDates,
  stageClampInvalidRows,
  stageInterpolateDates,
  stagePasteRows,
  stageScaleDates,
  stageToggleDeleteDates,
  undoBatchChange,
} from '../quoteEditorBatchStore';

function makeRow(date: string, close: number, prevClose: number | null = null): EodQuoteRow {
  return {
    date,
    open: close - 1,
    high: close + 2,
    low: close - 2,
    close,
    prevClose,
    volume: 1000,
    openInterest: 50,
  };
}

describe('quoteEditorGridModel', () => {
  it('derives decimals and formats prices dynamically by scale', () => {
    expect(decimalsFromScale(1)).toBe(0);
    expect(decimalsFromScale(100)).toBe(2);
    expect(decimalsFromScale(10000)).toBe(4);
    expect(decimalsFromScale(100_000_000)).toBe(8);

    expect(formatPriceByScale(123.4, 10000)).toBe('123.40');
    expect(formatPriceByScale(123.4567, 10000)).toBe('123.4567');
    expect(formatPriceByScale(0.00012345, 100_000_000)).toBe('0.00012345');
    expect(formatPriceByScale(42, 1)).toBe('42');
    expect(formatPriceByScale(null, 100)).toBe('—');

    expect(computePctChange(110, 100)).toBeCloseTo(10, 6);
    expect(computePctChange(110, 0)).toBeNull();
    expect(formatPctChange(1.234)).toBe('+1.23%');
    expect(formatPctChange(-2.5)).toBe('-2.50%');
    expect(formatPctChange(null)).toBe('—');
  });

  it('validates OHLC bounds, dates, and clamps invalid highs/lows', () => {
    expect(validateEodRow(makeRow('2026-10-05', 100)).valid).toBe(true);

    const badDate = validateEodRow(makeRow('2026-02-31', 100));
    expect(badDate.valid).toBe(false);
    expect(badDate.invalidFields).toContain('date');

    const badPrice = validateEodRow({ ...makeRow('2026-10-05', 100), open: 0 });
    expect(badPrice.valid).toBe(false);
    expect(badPrice.invalidFields).toContain('open');

    const badBounds = validateEodRow({
      ...makeRow('2026-10-05', 100),
      open: 100,
      high: 98,
      low: 103,
      close: 101,
    });
    expect(badBounds.valid).toBe(false);
    expect(badBounds.invalidFields).toContain('high');
    expect(badBounds.invalidFields).toContain('low');

    const clamped = clampOhlcBounds({
      open: 100,
      high: 98,
      low: 103,
      close: 101,
    });
    expect(clamped.high).toBe(103);
    expect(clamped.low).toBe(100);

    const badVolume = validateEodRow({ ...makeRow('2026-10-05', 100), volume: -1, openInterest: -2 });
    expect(badVolume.valid).toBe(false);
    expect(badVolume.invalidFields).toEqual(expect.arrayContaining(['volume', 'openInterest']));
  });

  it('round-trips TSV rows, parses CSV lines, and reports malformed rows', () => {
    const sample = [makeRow('2026-10-05', 105), makeRow('2026-10-06', 110)];
    const tsv = serializeEodRowsToTsv(sample);
    const parsed = parseEodRowsFromTsv(tsv);
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0].date).toBe('2026-10-05');
    expect(parsed.rows[0].openInterest).toBe(50);

    const csvParsed = parseEodRowsFromTsv(
      'Date,Open,High,Low,Close,Volume\n2026-10-07,100,105,99,104,5000\nbad-line',
    );
    expect(csvParsed.rows).toHaveLength(1);
    expect(csvParsed.rows[0].openInterest).toBe(0);
    expect(csvParsed.errors).toHaveLength(1);
    expect(csvParsed.errors[0]).toContain('Line 3');
  });

  it('computes clamped UTC date ranges for presets', () => {
    expect(computeDateRangeForPreset('ALL', '2026-10-15')).toEqual({ fromDate: '', toDate: '' });
    expect(computeDateRangeForPreset('1M', '2024-03-31')).toEqual({
      fromDate: '2024-02-29',
      toDate: '2024-03-31',
    });
    expect(computeDateRangeForPreset('1Y', '2026-10-15')).toEqual({
      fromDate: '2025-10-15',
      toDate: '2026-10-15',
    });
  });
});

describe('quoteEditorBatchStore', () => {
  const baseRows: EodQuoteRow[] = [
    makeRow('2026-10-05', 110, 100),
    makeRow('2026-10-04', 100, 95),
  ];

  it('tracks dirty edits, clears dirty state on revert, and supports undo/redo/discard', () => {
    let state = createQuoteBatchState(baseRows);
    state = stageCellEdit(state, '2026-10-05', 'close', 111);
    expect(getBatchSummary(state).editedCount).toBe(1);
    expect(getBatchSummary(state).canUndo).toBe(true);

    // Reverting to original value removes the dirty entry
    state = stageCellEdit(state, '2026-10-05', 'close', 110);
    expect(getBatchSummary(state).editedCount).toBe(0);
    expect(getBatchSummary(state).canUndo).toBe(true);

    state = undoBatchChange(state);
    expect(getBatchSummary(state).editedCount).toBe(1);
    state = redoBatchChange(state);
    expect(getBatchSummary(state).editedCount).toBe(0);

    state = stageCellEdit(state, '2026-10-05', 'close', 111);
    state = discardBatchChanges(state);
    expect(getBatchSummary(state).totalDirty).toBe(0);
  });

  it('handles add, overwrite existing, paste in single undo step, and delete toggle', () => {
    let state = createQuoteBatchState(baseRows);
    state = stageAddRow(state, makeRow('2026-10-06', 120));
    expect(getBatchSummary(state).addedCount).toBe(1);

    // Overwriting existing base date edits it rather than duplicating
    state = stageAddRow(state, makeRow('2026-10-04', 102));
    expect(getBatchSummary(state).editedCount).toBe(1);
    expect(getBatchSummary(state).addedCount).toBe(1);

    // Pasting multiple rows uses one undo step
    state = stagePasteRows(state, [
      { date: '2026-10-07', open: 120, high: 125, low: 119, close: 124, volume: 2000 },
      { date: '2026-10-08', open: 124, high: 130, low: 123, close: 128, volume: 2200 },
    ]);
    expect(getBatchSummary(state).addedCount).toBe(3);
    state = undoBatchChange(state);
    expect(getBatchSummary(state).addedCount).toBe(1);

    // Toggle delete removes added rows and marks/unmarks base rows
    state = stageToggleDeleteDates(state, ['2026-10-06', '2026-10-05']);
    expect(getBatchSummary(state).addedCount).toBe(0);
    expect(getBatchSummary(state).deletedCount).toBe(1);

    state = stageToggleDeleteDates(state, ['2026-10-05']);
    expect(getBatchSummary(state).deletedCount).toBe(0);
  });

  it('recomputes live prevClose while preserving oldest base row prevClose', () => {
    let state = createQuoteBatchState(baseRows);
    state = stageCellEdit(state, '2026-10-04', 'close', 105);
    const merged = getMergedStagedRows(state);
    expect(merged[0].date).toBe('2026-10-05');
    expect(merged[0].prevClose).toBe(105);
    expect(merged[1].date).toBe('2026-10-04');
    expect(merged[1].prevClose).toBe(95);
  });

  it('blocks commit on invalid rows, clamps H/L, and builds batch IPC request', () => {
    let state = createQuoteBatchState(baseRows);
    state = stageCellEdit(state, '2026-10-05', 'high', 90);
    expect(getBatchSummary(state).invalidCount).toBe(1);
    expect(getBatchSummary(state).canCommit).toBe(false);

    state = stageClampInvalidRows(state);
    expect(getBatchSummary(state).invalidCount).toBe(0);
    expect(getBatchSummary(state).canCommit).toBe(true);

    state = stageToggleDeleteDates(state, ['2026-10-04']);
    const req = buildBatchMutationRequest('NSE', 'TEST', state, true);
    expect(req.exchange).toBe('NSE');
    expect(req.symbol).toBe('TEST');
    expect(req.triggerAdjustedSync).toBe(true);
    expect(req.upserts).toHaveLength(1);
    expect(req.upserts[0].date).toBe('2026-10-05');
    expect(req.deletes).toEqual(['2026-10-04']);
  });

  it('supports undoable bulk scale, clamp on clean rows, and interpolation', () => {
    const r1 = makeRow('2026-10-01', 100);
    const r2 = { ...makeRow('2026-10-02', 200), high: 150, low: 210 };
    const r3 = makeRow('2026-10-03', 300);
    let state = createQuoteBatchState([r1, r2, r3]);

    // Invalid factor is a no-op
    expect(stageScaleDates(state, ['2026-10-01'], { priceFactor: 0, scaleVolume: true, roundDecimals: 2 })).toBe(state);

    // Scale 0.5x prices & 2x volume on r1
    state = stageScaleDates(state, ['2026-10-01'], { priceFactor: 0.5, scaleVolume: true, roundDecimals: 2 });
    const scaled = getMergedStagedRows(state).find((r) => r.date === '2026-10-01')!;
    expect(scaled.close).toBe(50);
    expect(scaled.volume).toBe(r1.volume * 2);

    // Clamp clean base row r2
    state = stageClampDates(state, ['2026-10-02']);
    const clamped = getMergedStagedRows(state).find((r) => r.date === '2026-10-02')!;
    expect(clamped.high).toBe(210);
    expect(clamped.low).toBe(150);

    // Interpolate middle row r2 from r1 (50) and r3 (300)
    state = stageInterpolateDates(state, ['2026-10-02'], 2);
    const interp = getMergedStagedRows(state).find((r) => r.date === '2026-10-02')!;
    expect(interp.close).toBe(175);

    // Undo / Redo round-trip
    state = undoBatchChange(state);
    expect(getMergedStagedRows(state).find((r) => r.date === '2026-10-02')!.close).toBe(200);
    state = redoBatchChange(state);
    expect(getMergedStagedRows(state).find((r) => r.date === '2026-10-02')!.close).toBe(175);
  });
});
