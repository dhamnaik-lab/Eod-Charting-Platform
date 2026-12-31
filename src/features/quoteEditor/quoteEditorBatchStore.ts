import type {
  BatchQuoteMutationRequest,
  BatchQuoteUpsertRow,
  EodQuoteRow,
} from '@/platform';
import {
  clampOhlcBounds,
  validateEodRow,
  type EditableEodField,
  type EodRowValidation,
} from './quoteEditorGridModel';

export type StagedRowState = 'clean' | 'edited' | 'added' | 'deleted';

export interface StagedQuoteRow extends EodQuoteRow {
  rowState: StagedRowState;
  dirtyFields: EditableEodField[];
  validation: EodRowValidation;
}

export interface QuoteBatchSnapshot {
  edits: Record<string, EodQuoteRow>;
  added: Record<string, EodQuoteRow>;
  deleted: Record<string, true>;
}

export interface QuoteBatchState extends QuoteBatchSnapshot {
  baseRows: EodQuoteRow[];
  undoStack: QuoteBatchSnapshot[];
  redoStack: QuoteBatchSnapshot[];
}

export interface QuoteBatchSummary {
  editedCount: number;
  addedCount: number;
  deletedCount: number;
  totalDirty: number;
  invalidCount: number;
  canUndo: boolean;
  canRedo: boolean;
  canCommit: boolean;
}

const MAX_UNDO_STEPS = 50;

const ALL_EDITABLE_FIELDS: readonly EditableEodField[] = [
  'date',
  'open',
  'high',
  'low',
  'close',
  'volume',
  'openInterest',
];

function cloneSnapshot(snapshot: QuoteBatchSnapshot): QuoteBatchSnapshot {
  const edits: Record<string, EodQuoteRow> = {};
  for (const [key, row] of Object.entries(snapshot.edits)) {
    edits[key] = { ...row };
  }
  const added: Record<string, EodQuoteRow> = {};
  for (const [key, row] of Object.entries(snapshot.added)) {
    added[key] = { ...row };
  }
  const deleted: Record<string, true> = { ...snapshot.deleted };
  return { edits, added, deleted };
}

function pushUndo(state: QuoteBatchState, next: QuoteBatchSnapshot): QuoteBatchState {
  const snapshot = cloneSnapshot(state);
  const undoStack =
    state.undoStack.length >= MAX_UNDO_STEPS
      ? [...state.undoStack.slice(state.undoStack.length - MAX_UNDO_STEPS + 1), snapshot]
      : [...state.undoStack, snapshot];
  return {
    baseRows: state.baseRows,
    ...next,
    undoStack,
    redoStack: [],
  };
}

function getBaseRowMap(baseRows: readonly EodQuoteRow[]): Map<string, EodQuoteRow> {
  const map = new Map<string, EodQuoteRow>();
  for (const row of baseRows) {
    map.set(row.date, row);
  }
  return map;
}

function valuesEqual(left: number | string, right: number | string): boolean {
  if (typeof left === 'number' && typeof right === 'number') {
    return Object.is(left, right);
  }
  return left === right;
}

function getDirtyFields(base: EodQuoteRow, current: EodQuoteRow): EditableEodField[] {
  const dirty: EditableEodField[] = [];
  for (const field of ALL_EDITABLE_FIELDS) {
    if (!valuesEqual(base[field], current[field])) {
      dirty.push(field);
    }
  }
  return dirty;
}

function applyFieldValue(
  row: EodQuoteRow,
  field: EditableEodField,
  rawValue: number | string,
): EodQuoteRow {
  if (field === 'date') {
    return { ...row, date: String(rawValue).trim() };
  }
  const parsed =
    typeof rawValue === 'number'
      ? rawValue
      : rawValue.trim() === ''
        ? field === 'volume' || field === 'openInterest'
          ? 0
          : Number.NaN
        : Number(rawValue.trim());
  return { ...row, [field]: parsed };
}

export function createQuoteBatchState(baseRows: EodQuoteRow[]): QuoteBatchState {
  return {
    baseRows: baseRows.map((row) => ({ ...row })),
    edits: {},
    added: {},
    deleted: {},
    undoStack: [],
    redoStack: [],
  };
}

export function stageCellEdit(
  state: QuoteBatchState,
  rowDate: string,
  field: EditableEodField,
  rawValue: number | string,
): QuoteBatchState {
  const baseMap = getBaseRowMap(state.baseRows);
  const existingAdded = state.added[rowDate];

  if (existingAdded) {
    const updated = applyFieldValue(existingAdded, field, rawValue);
    if (field === 'date') {
      const nextDate = updated.date;
      if (!nextDate) {
        return state;
      }
      if (nextDate !== rowDate && (baseMap.has(nextDate) || nextDate in state.added)) {
        return state;
      }
      const next = cloneSnapshot(state);
      delete next.added[rowDate];
      next.added[nextDate] = updated;
      return pushUndo(state, next);
    }
    if (getDirtyFields(existingAdded, updated).length === 0) {
      return state;
    }
    const next = cloneSnapshot(state);
    next.added[rowDate] = updated;
    return pushUndo(state, next);
  }

  const baseRow = baseMap.get(rowDate);
  if (!baseRow || state.deleted[rowDate] || field === 'date') {
    return state;
  }

  const current = state.edits[rowDate] ?? baseRow;
  const updated = applyFieldValue(current, field, rawValue);
  if (getDirtyFields(current, updated).length === 0) {
    return state;
  }

  const next = cloneSnapshot(state);
  if (getDirtyFields(baseRow, updated).length === 0) {
    delete next.edits[rowDate];
  } else {
    next.edits[rowDate] = updated;
  }
  return pushUndo(state, next);
}

function applyRowUpsertToSnapshot(
  next: QuoteBatchSnapshot,
  baseMap: Map<string, EodQuoteRow>,
  row: EodQuoteRow,
): void {
  const baseRow = baseMap.get(row.date);
  if (baseRow) {
    delete next.deleted[row.date];
    const merged: EodQuoteRow = {
      ...baseRow,
      ...row,
      date: baseRow.date,
      prevClose: baseRow.prevClose,
    };
    if (getDirtyFields(baseRow, merged).length === 0) {
      delete next.edits[row.date];
    } else {
      next.edits[row.date] = merged;
    }
    return;
  }
  next.added[row.date] = { ...row };
}

export function stageAddRow(state: QuoteBatchState, row: EodQuoteRow): QuoteBatchState {
  const baseMap = getBaseRowMap(state.baseRows);
  const next = cloneSnapshot(state);
  applyRowUpsertToSnapshot(next, baseMap, row);
  return pushUndo(state, next);
}

export function stagePasteRows(
  state: QuoteBatchState,
  rows: readonly BatchQuoteUpsertRow[],
): QuoteBatchState {
  if (rows.length === 0) {
    return state;
  }
  const baseMap = getBaseRowMap(state.baseRows);
  const next = cloneSnapshot(state);
  for (const row of rows) {
    applyRowUpsertToSnapshot(next, baseMap, {
      date: row.date,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      prevClose: null,
      volume: row.volume,
      openInterest: row.openInterest ?? 0,
    });
  }
  return pushUndo(state, next);
}

export function stageToggleDeleteDates(
  state: QuoteBatchState,
  dates: readonly string[],
): QuoteBatchState {
  if (dates.length === 0) {
    return state;
  }
  const uniqueDates = Array.from(new Set(dates));
  const baseMap = getBaseRowMap(state.baseRows);
  const next = cloneSnapshot(state);

  const selectedBaseDates: string[] = [];
  let changed = false;

  for (const date of uniqueDates) {
    if (date in next.added) {
      delete next.added[date];
      changed = true;
    } else if (baseMap.has(date)) {
      selectedBaseDates.push(date);
    }
  }

  if (selectedBaseDates.length > 0) {
    const allAlreadyDeleted = selectedBaseDates.every((date) => next.deleted[date]);
    if (allAlreadyDeleted) {
      for (const date of selectedBaseDates) {
        delete next.deleted[date];
        changed = true;
      }
    } else {
      for (const date of selectedBaseDates) {
        if (!next.deleted[date]) {
          next.deleted[date] = true;
          delete next.edits[date];
          changed = true;
        }
      }
    }
  }

  return changed ? pushUndo(state, next) : state;
}

export function stageClampInvalidRows(state: QuoteBatchState): QuoteBatchState {
  const baseMap = getBaseRowMap(state.baseRows);
  const next = cloneSnapshot(state);
  let changed = false;

  for (const [date, row] of Object.entries(next.edits)) {
    const validation = validateEodRow(row);
    if (
      validation.invalidFields.includes('high') ||
      validation.invalidFields.includes('low')
    ) {
      const clamped = clampOhlcBounds(row);
      const baseRow = baseMap.get(date);
      if (baseRow && getDirtyFields(baseRow, clamped).length === 0) {
        delete next.edits[date];
      } else {
        next.edits[date] = clamped;
      }
      changed = true;
    }
  }

  for (const [date, row] of Object.entries(next.added)) {
    const validation = validateEodRow(row);
    if (
      validation.invalidFields.includes('high') ||
      validation.invalidFields.includes('low')
    ) {
      next.added[date] = clampOhlcBounds(row);
      changed = true;
    }
  }

  return changed ? pushUndo(state, next) : state;
}

function roundToDecimals(value: number, decimals: number): number {
  const safeDecimals = Math.max(0, Math.min(8, Math.trunc(decimals)));
  const factor = 10 ** safeDecimals;
  return Math.round(value * factor) / factor;
}

function applyEodRowTransform(
  state: QuoteBatchState,
  next: QuoteBatchSnapshot,
  baseMap: Map<string, EodQuoteRow>,
  date: string,
  transformed: EodQuoteRow,
): boolean {
  if (next.added[date]) {
    if (getDirtyFields(next.added[date], transformed).length === 0) {
      return false;
    }
    next.added[date] = transformed;
    return true;
  }
  const baseRow = baseMap.get(date);
  if (!baseRow || next.deleted[date]) {
    return false;
  }
  const current = next.edits[date] ?? baseRow;
  if (getDirtyFields(current, transformed).length === 0) {
    return false;
  }
  if (getDirtyFields(baseRow, transformed).length === 0) {
    delete next.edits[date];
  } else {
    next.edits[date] = transformed;
  }
  return true;
}

export function stageScaleDates(
  state: QuoteBatchState,
  dates: readonly string[],
  options: { priceFactor: number; scaleVolume: boolean; roundDecimals: number },
): QuoteBatchState {
  const { priceFactor, scaleVolume, roundDecimals } = options;
  if (!Number.isFinite(priceFactor) || priceFactor <= 0 || dates.length === 0) {
    return state;
  }
  const baseMap = getBaseRowMap(state.baseRows);
  const next = cloneSnapshot(state);
  let changed = false;
  const seen = new Set<string>();

  for (const date of dates) {
    if (seen.has(date)) continue;
    seen.add(date);
    const current = next.added[date] ?? (next.deleted[date] ? undefined : next.edits[date] ?? baseMap.get(date));
    if (!current) continue;
    const nextVolume = scaleVolume
      ? Math.max(0, Math.round(current.volume / priceFactor))
      : current.volume;
    const transformed: EodQuoteRow = {
      ...current,
      open: roundToDecimals(current.open * priceFactor, roundDecimals),
      high: roundToDecimals(current.high * priceFactor, roundDecimals),
      low: roundToDecimals(current.low * priceFactor, roundDecimals),
      close: roundToDecimals(current.close * priceFactor, roundDecimals),
      volume: nextVolume,
    };
    if (applyEodRowTransform(state, next, baseMap, date, transformed)) {
      changed = true;
    }
  }

  return changed ? pushUndo(state, next) : state;
}

export function stageClampDates(
  state: QuoteBatchState,
  dates: readonly string[],
): QuoteBatchState {
  if (dates.length === 0) {
    return state;
  }
  const baseMap = getBaseRowMap(state.baseRows);
  const next = cloneSnapshot(state);
  let changed = false;
  const seen = new Set<string>();

  for (const date of dates) {
    if (seen.has(date)) continue;
    seen.add(date);
    const current = next.added[date] ?? (next.deleted[date] ? undefined : next.edits[date] ?? baseMap.get(date));
    if (!current) continue;
    const clamped = clampOhlcBounds(current);
    if (applyEodRowTransform(state, next, baseMap, date, clamped)) {
      changed = true;
    }
  }

  return changed ? pushUndo(state, next) : state;
}

function isValidEodNeighbor(row: StagedQuoteRow): boolean {
  return (
    row.rowState !== 'deleted' &&
    Number.isFinite(row.open) &&
    row.open > 0 &&
    Number.isFinite(row.high) &&
    row.high > 0 &&
    Number.isFinite(row.low) &&
    row.low > 0 &&
    Number.isFinite(row.close) &&
    row.close > 0
  );
}

export function stageInterpolateDates(
  state: QuoteBatchState,
  dates: readonly string[],
  roundDecimals: number,
): QuoteBatchState {
  if (dates.length === 0) {
    return state;
  }
  const targetSet = new Set(dates);
  const chronological = getMergedStagedRows(state)
    .slice()
    .sort((left, right) => left.date.localeCompare(right.date));
  const baseMap = getBaseRowMap(state.baseRows);
  const next = cloneSnapshot(state);
  let changed = false;

  for (let idx = 0; idx < chronological.length; idx += 1) {
    const row = chronological[idx];
    if (!targetSet.has(row.date) || row.rowState === 'deleted') {
      continue;
    }
    let prevIdx = -1;
    for (let j = idx - 1; j >= 0; j -= 1) {
      if (!targetSet.has(chronological[j].date) && isValidEodNeighbor(chronological[j])) {
        prevIdx = j;
        break;
      }
    }
    let nextIdx = -1;
    for (let j = idx + 1; j < chronological.length; j += 1) {
      if (!targetSet.has(chronological[j].date) && isValidEodNeighbor(chronological[j])) {
        nextIdx = j;
        break;
      }
    }
    if (prevIdx < 0 && nextIdx < 0) {
      continue;
    }
    const prev = prevIdx >= 0 ? chronological[prevIdx] : chronological[nextIdx];
    const after = nextIdx >= 0 ? chronological[nextIdx] : chronological[prevIdx];
    const ratio = prevIdx >= 0 && nextIdx >= 0 ? (idx - prevIdx) / (nextIdx - prevIdx) : 0;
    const lerp = (a: number, b: number) => roundToDecimals(a + (b - a) * ratio, roundDecimals);
    const open = lerp(prev.open, after.open);
    const close = lerp(prev.close, after.close);
    const rawHigh = lerp(prev.high, after.high);
    const rawLow = lerp(prev.low, after.low);
    const high = Math.max(open, close, rawHigh, rawLow);
    const low = Math.min(open, close, rawHigh, rawLow);
    const transformed: EodQuoteRow = {
      ...row,
      open,
      high,
      low,
      close,
    };
    if (applyEodRowTransform(state, next, baseMap, row.date, transformed)) {
      changed = true;
    }
  }

  return changed ? pushUndo(state, next) : state;
}

export function undoBatchChange(state: QuoteBatchState): QuoteBatchState {
  if (state.undoStack.length === 0) {
    return state;
  }
  const previous = state.undoStack[state.undoStack.length - 1];
  return {
    baseRows: state.baseRows,
    ...cloneSnapshot(previous),
    undoStack: state.undoStack.slice(0, -1),
    redoStack: [...state.redoStack, cloneSnapshot(state)],
  };
}

export function redoBatchChange(state: QuoteBatchState): QuoteBatchState {
  if (state.redoStack.length === 0) {
    return state;
  }
  const next = state.redoStack[state.redoStack.length - 1];
  return {
    baseRows: state.baseRows,
    ...cloneSnapshot(next),
    undoStack: [...state.undoStack, cloneSnapshot(state)],
    redoStack: state.redoStack.slice(0, -1),
  };
}

export function discardBatchChanges(state: QuoteBatchState): QuoteBatchState {
  return createQuoteBatchState(state.baseRows);
}

const VALID_RESULT: EodRowValidation = {
  valid: true,
  errors: [],
  invalidFields: [],
};

export function getMergedStagedRows(state: QuoteBatchState): StagedQuoteRow[] {
  const baseMap = getBaseRowMap(state.baseRows);
  const merged: Array<{
    row: EodQuoteRow;
    rowState: StagedRowState;
    dirtyFields: EditableEodField[];
  }> = [];

  for (const baseRow of state.baseRows) {
    if (state.deleted[baseRow.date]) {
      merged.push({
        row: { ...baseRow },
        rowState: 'deleted',
        dirtyFields: [],
      });
    } else if (state.edits[baseRow.date]) {
      const edited = state.edits[baseRow.date];
      merged.push({
        row: { ...edited },
        rowState: 'edited',
        dirtyFields: getDirtyFields(baseRow, edited),
      });
    } else {
      merged.push({
        row: { ...baseRow },
        rowState: 'clean',
        dirtyFields: [],
      });
    }
  }

  for (const addedRow of Object.values(state.added)) {
    merged.push({
      row: { ...addedRow },
      rowState: 'added',
      dirtyFields: [...ALL_EDITABLE_FIELDS],
    });
  }

  merged.sort((left, right) => left.row.date.localeCompare(right.row.date));

  let previousClose: number | null = null;
  let sawFirstActive = false;
  for (const entry of merged) {
    if (entry.rowState === 'deleted') {
      continue;
    }
    if (!sawFirstActive) {
      sawFirstActive = true;
      const baseRow = baseMap.get(entry.row.date);
      entry.row.prevClose = baseRow ? baseRow.prevClose : null;
    } else {
      entry.row.prevClose = previousClose;
    }
    previousClose = entry.row.close;
  }

  merged.sort((left, right) => right.row.date.localeCompare(left.row.date));

  return merged.map((entry) => ({
    ...entry.row,
    rowState: entry.rowState,
    dirtyFields: entry.dirtyFields,
    validation: entry.rowState === 'deleted' ? VALID_RESULT : validateEodRow(entry.row),
  }));
}

export function getBatchSummary(state: QuoteBatchState): QuoteBatchSummary {
  const editedRows = Object.values(state.edits);
  const addedRows = Object.values(state.added);
  const deletedCount = Object.keys(state.deleted).length;
  const editedCount = editedRows.length;
  const addedCount = addedRows.length;
  const totalDirty = editedCount + addedCount + deletedCount;

  let invalidCount = 0;
  for (const row of editedRows) {
    if (!validateEodRow(row).valid) {
      invalidCount += 1;
    }
  }
  for (const row of addedRows) {
    if (!validateEodRow(row).valid) {
      invalidCount += 1;
    }
  }

  return {
    editedCount,
    addedCount,
    deletedCount,
    totalDirty,
    invalidCount,
    canUndo: state.undoStack.length > 0,
    canRedo: state.redoStack.length > 0,
    canCommit: totalDirty > 0 && invalidCount === 0,
  };
}

export function buildBatchMutationRequest(
  exchange: string,
  symbol: string,
  state: QuoteBatchState,
  triggerAdjustedSync = true,
): BatchQuoteMutationRequest {
  const upserts = [...Object.values(state.edits), ...Object.values(state.added)]
    .sort((left, right) => left.date.localeCompare(right.date))
    .map((row) => ({
      date: row.date,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume,
      openInterest: row.openInterest,
    }));
  const deletes = Object.keys(state.deleted).sort((left, right) => left.localeCompare(right));
  return {
    exchange,
    symbol,
    upserts,
    deletes,
    triggerAdjustedSync,
  };
}
