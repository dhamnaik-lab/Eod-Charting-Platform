import type {
  BatchIntradayQuoteMutationRequest,
  IntradayQuoteDeleteKey,
  IntradayQuoteRow,
  IntradayQuoteStoreKind,
  IntradayQuoteUpsertRow,
} from '@/platform';
import {
  decimalsFromScale,
  formatPriceByScale,
  isValidIsoDate,
} from './quoteEditorGridModel';

export const MICROS_PER_SECOND = 1_000_000;
export const MICROS_PER_MINUTE = 60 * MICROS_PER_SECOND;
export const MICROS_PER_HOUR = 60 * MICROS_PER_MINUTE;
export const MICROS_PER_DAY = 86_400 * MICROS_PER_SECOND;

export const BAR_FLAG_BUILT_FROM_TICKS = 1 << 0;
export const BAR_FLAG_IMPORTED = 1 << 1;
export const BAR_FLAG_SPIKE_FILTERED = 1 << 3;
export const BAR_FLAG_MANUAL = 1 << 4;

export const UTC_OFFSET_MIN_MINUTES = -720;
export const UTC_OFFSET_MAX_MINUTES = 840;
export const UTC_OFFSET_STEP_MINUTES = 15;

export const QUOTE_TIMEZONE_OFFSET_OPTIONS: readonly number[] = (() => {
  const options: number[] = [];
  for (
    let offset = UTC_OFFSET_MIN_MINUTES;
    offset <= UTC_OFFSET_MAX_MINUTES;
    offset += UTC_OFFSET_STEP_MINUTES
  ) {
    options.push(offset);
  }
  return options;
})();

export type EditableIntradayField =
  | 'timestamp'
  | 'date'
  | 'open'
  | 'high'
  | 'low'
  | 'close'
  | 'price'
  | 'volume'
  | 'size'
  | 'openInterest'
  | 'tradeCount'
  | 'side';

export type StagedIntradayRowState = 'clean' | 'edited' | 'added' | 'deleted';

export interface IntradayRowValidation {
  valid: boolean;
  errors: string[];
  invalidFields: EditableIntradayField[];
}

export interface StagedIntradayRow extends IntradayQuoteRow {
  rowKey: string;
  rowState: StagedIntradayRowState;
  dirtyFields: EditableIntradayField[];
  validation: IntradayRowValidation;
  isNew: boolean;
}

export interface IntradayBatchSnapshot {
  edits: Record<string, IntradayQuoteRow>;
  added: Record<string, IntradayQuoteRow>;
  deleted: Record<string, true>;
}

export interface IntradayBatchState extends IntradayBatchSnapshot {
  store: IntradayQuoteStoreKind;
  baseRows: IntradayQuoteRow[];
  undoStack: IntradayBatchSnapshot[];
  redoStack: IntradayBatchSnapshot[];
}

export interface IntradayBatchSummary {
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

function floorDiv(value: number, divisor: number): number {
  return Math.floor(value / divisor);
}

function euclideanMod(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function pad2(value: number): string {
  return String(Math.trunc(value)).padStart(2, '0');
}

function pad4(value: number): string {
  return String(Math.trunc(value)).padStart(4, '0');
}

export function isValidUtcOffsetMinutes(offsetMinutes: number): boolean {
  return (
    Number.isInteger(offsetMinutes) &&
    offsetMinutes >= UTC_OFFSET_MIN_MINUTES &&
    offsetMinutes <= UTC_OFFSET_MAX_MINUTES &&
    offsetMinutes % UTC_OFFSET_STEP_MINUTES === 0
  );
}

export function formatUtcOffsetLabel(offsetMinutes: number): string {
  if (!Number.isFinite(offsetMinutes)) {
    return 'UTC+00:00';
  }
  const rounded = Math.trunc(offsetMinutes);
  const sign = rounded < 0 ? '-' : '+';
  const abs = Math.abs(rounded);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  return `UTC${sign}${pad2(hours)}:${pad2(minutes)}`;
}

export function formatUtcUsToDisplayParts(
  timeUs: number,
  offsetMinutes: number,
  includeMicros: boolean,
): { displayDate: string; displayTime: string } {
  const localUs = timeUs + offsetMinutes * MICROS_PER_MINUTE;
  const dayNumber = floorDiv(localUs, MICROS_PER_DAY);
  const remUs = euclideanMod(localUs, MICROS_PER_DAY);
  const utcDate = new Date(dayNumber * 86_400_000);
  const year = utcDate.getUTCFullYear();
  const month = utcDate.getUTCMonth() + 1;
  const day = utcDate.getUTCDate();
  const hour = floorDiv(remUs, MICROS_PER_HOUR);
  const minute = floorDiv(remUs, MICROS_PER_MINUTE) % 60;
  const second = floorDiv(remUs, MICROS_PER_SECOND) % 60;
  const micros = euclideanMod(remUs, MICROS_PER_SECOND);
  const displayDate = `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
  const displayTime =
    includeMicros && micros > 0
      ? `${pad2(hour)}:${pad2(minute)}:${pad2(second)}.${String(micros).padStart(6, '0')}`
      : `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;
  return { displayDate, displayTime };
}

export function utcMidnightUsFromIsoDate(isoDate: string): number | null {
  if (!isValidIsoDate(isoDate)) {
    return null;
  }
  const [y, m, d] = isoDate.trim().split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d);
  if (!Number.isFinite(ms)) {
    return null;
  }
  return Math.trunc(ms / 1000) * MICROS_PER_SECOND;
}

export function addDaysIsoDate(isoDate: string, deltaDays: number): string {
  const baseMs = isValidIsoDate(isoDate)
    ? Date.UTC(
        Number(isoDate.slice(0, 4)),
        Number(isoDate.slice(5, 7)) - 1,
        Number(isoDate.slice(8, 10)),
      )
    : Date.now();
  const shifted = new Date(baseMs + deltaDays * 86_400_000);
  return `${pad4(shifted.getUTCFullYear())}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

export function parseDisplayDateTimeToUtcUs(
  input: string,
  offsetMinutes: number,
  store: IntradayQuoteStoreKind,
): number | null {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/.exec(
      input.trim(),
    );
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  const micros = match[7] ? Number(match[7].padEnd(6, '0')) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }
  const dateObj = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    dateObj.getUTCFullYear() !== year ||
    dateObj.getUTCMonth() + 1 !== month ||
    dateObj.getUTCDate() !== day
  ) {
    return null;
  }

  const localUs =
    Math.trunc(dateObj.getTime() / 1000) * MICROS_PER_SECOND + micros;
  const utcUs = localUs - offsetMinutes * MICROS_PER_MINUTE;
  if (!Number.isSafeInteger(utcUs)) {
    return null;
  }
  if (store === 'bars_1m' && euclideanMod(utcUs, MICROS_PER_MINUTE) !== 0) {
    return null;
  }
  if (store === 'bars_1s' && euclideanMod(utcUs, MICROS_PER_SECOND) !== 0) {
    return null;
  }
  return utcUs;
}

export function formatSizeByScale(
  value: number | null | undefined,
  sizeScale: number,
): string {
  if (value == null || !Number.isFinite(value)) {
    return '—';
  }
  if (!Number.isFinite(sizeScale) || sizeScale <= 1) {
    return Math.round(value).toLocaleString();
  }
  const maxDecimals = decimalsFromScale(sizeScale);
  const fixed = value.toFixed(maxDecimals);
  if (maxDecimals === 0) {
    return fixed;
  }
  const [intPart, fracPart = ''] = fixed.split('.');
  let end = fracPart.length;
  while (end > 0 && fracPart[end - 1] === '0') {
    end -= 1;
  }
  return end > 0 ? `${intPart}.${fracPart.slice(0, end)}` : intPart;
}

export function formatIntradayDisplayTimestamp(row: IntradayQuoteRow): string {
  if (!row.displayTime) {
    return row.displayDate;
  }
  return `${row.displayDate} ${row.displayTime}`;
}

export function intradayRowKey(
  store: IntradayQuoteStoreKind,
  row: Pick<IntradayQuoteRow, 'timeUs' | 'sequence' | 'displayDate'>,
  syntheticId?: string,
): string {
  if (store === 'broker_daily') {
    return row.displayDate;
  }
  if (store === 'ticks') {
    if (syntheticId) {
      return `new:${syntheticId}`;
    }
    return `${row.timeUs}:${row.sequence ?? 0}`;
  }
  return String(row.timeUs);
}

export function getEditableFieldsForStore(
  store: IntradayQuoteStoreKind,
  isNew: boolean,
): readonly EditableIntradayField[] {
  if (store === 'broker_daily') {
    return isNew
      ? ['date', 'open', 'high', 'low', 'close', 'volume', 'openInterest']
      : ['open', 'high', 'low', 'close', 'volume', 'openInterest'];
  }
  if (store === 'ticks') {
    return isNew
      ? ['timestamp', 'price', 'size', 'side']
      : ['price', 'size', 'side'];
  }
  return isNew
    ? ['timestamp', 'open', 'high', 'low', 'close', 'volume', 'openInterest', 'tradeCount']
    : ['open', 'high', 'low', 'close', 'volume', 'openInterest', 'tradeCount'];
}

export function validateIntradayRow(
  store: IntradayQuoteStoreKind,
  row: IntradayQuoteRow,
): IntradayRowValidation {
  const errors: string[] = [];
  const invalidSet = new Set<EditableIntradayField>();
  const addError = (field: EditableIntradayField, msg: string) => {
    errors.push(msg);
    invalidSet.add(field);
  };

  if (store === 'ticks') {
    if (!Number.isSafeInteger(row.timeUs)) {
      addError('timestamp', 'Timestamp must be a valid integer UTC microsecond value.');
    }
    if (row.price == null || !Number.isFinite(row.price) || row.price <= 0) {
      addError('price', 'Tick price must be positive.');
    }
    if (row.size == null || !Number.isFinite(row.size) || row.size < 0) {
      addError('size', 'Tick size must be non-negative.');
    }
    if (row.side !== 'UNKNOWN' && row.side !== 'BUY' && row.side !== 'SELL') {
      addError('side', 'Tick side must be UNKNOWN, BUY, or SELL.');
    }
    return {
      valid: errors.length === 0,
      errors,
      invalidFields: Array.from(invalidSet),
    };
  }

  if (store === 'broker_daily') {
    if (!isValidIsoDate(row.displayDate)) {
      addError('date', 'Date must be a valid YYYY-MM-DD calendar date.');
    }
  } else {
    if (!Number.isSafeInteger(row.timeUs)) {
      addError('timestamp', 'Timestamp must be a valid UTC microsecond value.');
    } else if (store === 'bars_1m' && euclideanMod(row.timeUs, MICROS_PER_MINUTE) !== 0) {
      addError('timestamp', '1-minute bar timestamp must align to a whole minute.');
    } else if (store === 'bars_1s' && euclideanMod(row.timeUs, MICROS_PER_SECOND) !== 0) {
      addError('timestamp', '1-second bar timestamp must align to a whole second.');
    }
  }

  const open = row.open;
  const high = row.high;
  const low = row.low;
  const close = row.close;
  if (open == null || !Number.isFinite(open) || open <= 0) {
    addError('open', 'Open must be positive.');
  }
  if (high == null || !Number.isFinite(high) || high <= 0) {
    addError('high', 'High must be positive.');
  }
  if (low == null || !Number.isFinite(low) || low <= 0) {
    addError('low', 'Low must be positive.');
  }
  if (close == null || !Number.isFinite(close) || close <= 0) {
    addError('close', 'Close must be positive.');
  }

  if (
    open != null &&
    high != null &&
    low != null &&
    close != null &&
    Number.isFinite(open) &&
    Number.isFinite(high) &&
    Number.isFinite(low) &&
    Number.isFinite(close)
  ) {
    if (high < low) {
      addError('high', 'High cannot be lower than Low.');
      addError('low', 'Low cannot be higher than High.');
    }
    if (high < open || high < close) {
      addError('high', 'High must be >= Open and Close.');
    }
    if (low > open || low > close) {
      addError('low', 'Low must be <= Open and Close.');
    }
  }

  if (row.volume != null && (!Number.isFinite(row.volume) || row.volume < 0)) {
    addError('volume', 'Volume must be non-negative.');
  }
  if (
    row.openInterest != null &&
    (!Number.isFinite(row.openInterest) || row.openInterest < 0)
  ) {
    addError('openInterest', 'Open interest must be non-negative.');
  }
  if (store !== 'broker_daily') {
    if (
      row.tradeCount != null &&
      (!Number.isInteger(row.tradeCount) || row.tradeCount < 0)
    ) {
      addError('tradeCount', 'Trade count must be a non-negative integer.');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    invalidFields: Array.from(invalidSet),
  };
}

export function serializeIntradayRowsToTsv(
  store: IntradayQuoteStoreKind,
  rows: readonly IntradayQuoteRow[],
  priceScale: number,
  sizeScale: number,
): string {
  if (store === 'broker_daily') {
    const lines = ['Date\tOpen\tHigh\tLow\tClose\tPrevClose\tVolume\tOI'];
    for (const row of rows) {
      lines.push(
        [
          row.displayDate,
          formatPriceByScale(row.open, priceScale),
          formatPriceByScale(row.high, priceScale),
          formatPriceByScale(row.low, priceScale),
          formatPriceByScale(row.close, priceScale),
          row.prevClose != null ? formatPriceByScale(row.prevClose, priceScale) : '',
          row.volume != null ? String(Math.round(row.volume)) : '0',
          row.openInterest != null ? String(Math.round(row.openInterest)) : '0',
        ].join('\t'),
      );
    }
    return lines.join('\n');
  }
  if (store === 'ticks') {
    const lines = ['Timestamp\tSeq\tPrice\tSize\tSide'];
    for (const row of rows) {
      lines.push(
        [
          formatIntradayDisplayTimestamp(row),
          row.sequence ?? 0,
          formatPriceByScale(row.price, priceScale),
          row.size != null ? formatSizeByScale(row.size, sizeScale) : '0',
          row.side ?? 'UNKNOWN',
        ].join('\t'),
      );
    }
    return lines.join('\n');
  }
  const lines = ['Timestamp\tOpen\tHigh\tLow\tClose\tVolume\tOI\tTrades\tFlags'];
  for (const row of rows) {
    lines.push(
      [
        formatIntradayDisplayTimestamp(row),
        formatPriceByScale(row.open, priceScale),
        formatPriceByScale(row.high, priceScale),
        formatPriceByScale(row.low, priceScale),
        formatPriceByScale(row.close, priceScale),
        row.volume != null ? formatSizeByScale(row.volume, sizeScale) : '0',
        row.openInterest != null ? formatSizeByScale(row.openInterest, sizeScale) : '0',
        row.tradeCount ?? 0,
        row.flags,
      ].join('\t'),
    );
  }
  return lines.join('\n');
}

function cloneSnapshot(snapshot: IntradayBatchSnapshot): IntradayBatchSnapshot {
  const edits: Record<string, IntradayQuoteRow> = {};
  for (const [k, v] of Object.entries(snapshot.edits)) {
    edits[k] = { ...v };
  }
  const added: Record<string, IntradayQuoteRow> = {};
  for (const [k, v] of Object.entries(snapshot.added)) {
    added[k] = { ...v };
  }
  return {
    edits,
    added,
    deleted: { ...snapshot.deleted },
  };
}

function pushUndo(
  state: IntradayBatchState,
  next: IntradayBatchSnapshot,
): IntradayBatchState {
  const snapshot = cloneSnapshot(state);
  const undoStack =
    state.undoStack.length >= MAX_UNDO_STEPS
      ? [...state.undoStack.slice(state.undoStack.length - MAX_UNDO_STEPS + 1), snapshot]
      : [...state.undoStack, snapshot];
  return {
    store: state.store,
    baseRows: state.baseRows,
    ...next,
    undoStack,
    redoStack: [],
  };
}

function valuesEqual(
  left: number | string | boolean | null | undefined,
  right: number | string | boolean | null | undefined,
): boolean {
  if (typeof left === 'number' && typeof right === 'number') {
    return Object.is(left, right);
  }
  return left === right;
}

function getDirtyFields(
  store: IntradayQuoteStoreKind,
  base: IntradayQuoteRow,
  current: IntradayQuoteRow,
): EditableIntradayField[] {
  const dirty: EditableIntradayField[] = [];
  for (const field of getEditableFieldsForStore(store, false)) {
    if (field === 'side') {
      if (!valuesEqual(base.side, current.side)) dirty.push(field);
    } else if (field === 'tradeCount') {
      if (!valuesEqual(base.tradeCount, current.tradeCount)) dirty.push(field);
    } else if (!valuesEqual(base[field as keyof IntradayQuoteRow] as number | null, current[field as keyof IntradayQuoteRow] as number | null)) {
      dirty.push(field);
    }
  }
  return dirty;
}

function getBaseRowMap(
  store: IntradayQuoteStoreKind,
  baseRows: readonly IntradayQuoteRow[],
): Map<string, IntradayQuoteRow> {
  const map = new Map<string, IntradayQuoteRow>();
  for (const row of baseRows) {
    map.set(intradayRowKey(store, row), row);
  }
  return map;
}

function parseNumericInput(raw: number | string): number {
  if (typeof raw === 'number') {
    return raw;
  }
  const cleaned = raw.trim().replace(/,/g, '');
  if (cleaned === '') {
    return Number.NaN;
  }
  return Number(cleaned);
}

function applyIntradayFieldValue(
  store: IntradayQuoteStoreKind,
  row: IntradayQuoteRow,
  field: EditableIntradayField,
  rawValue: number | string,
  resolvedOffsetMinutes: number,
): IntradayQuoteRow {
  if (field === 'date') {
    const nextDate = String(rawValue).trim();
    const utcUs = utcMidnightUsFromIsoDate(nextDate);
    return {
      ...row,
      displayDate: nextDate,
      displayTime: '',
      timeUs: utcUs ?? row.timeUs,
    };
  }
  if (field === 'timestamp') {
    const text = String(rawValue).trim();
    const parsedUs = parseDisplayDateTimeToUtcUs(text, resolvedOffsetMinutes, store);
    if (parsedUs == null) {
      return {
        ...row,
        displayDate: text,
        displayTime: '',
        timeUs: Number.NaN,
      };
    }
    const parts = formatUtcUsToDisplayParts(
      parsedUs,
      resolvedOffsetMinutes,
      store === 'ticks',
    );
    return {
      ...row,
      timeUs: parsedUs,
      displayDate: parts.displayDate,
      displayTime: parts.displayTime,
    };
  }
  if (field === 'side') {
    const upper = String(rawValue).trim().toUpperCase();
    const normalized =
      upper === 'BUY' || upper === 'SELL' ? upper : upper === 'UNKNOWN' ? 'UNKNOWN' : (upper as 'UNKNOWN');
    return {
      ...row,
      side: normalized,
    };
  }
  const numeric =
    typeof rawValue === 'string' &&
    rawValue.trim() === '' &&
    (field === 'volume' || field === 'openInterest' || field === 'tradeCount')
      ? 0
      : parseNumericInput(rawValue);
  if (field === 'tradeCount') {
    return { ...row, tradeCount: numeric };
  }
  return {
    ...row,
    [field]: numeric,
  };
}

export function createIntradayBatchState(
  store: IntradayQuoteStoreKind,
  baseRows: readonly IntradayQuoteRow[],
): IntradayBatchState {
  return {
    store,
    baseRows: baseRows.map((row) => ({ ...row })),
    edits: {},
    added: {},
    deleted: {},
    undoStack: [],
    redoStack: [],
  };
}

export function getMergedStagedIntradayRows(
  state: IntradayBatchState,
): StagedIntradayRow[] {
  const rows: StagedIntradayRow[] = [];

  for (const [key, row] of Object.entries(state.added)) {
    rows.push({
      ...row,
      rowKey: key,
      rowState: 'added',
      dirtyFields: [...getEditableFieldsForStore(state.store, true)],
      validation: validateIntradayRow(state.store, row),
      isNew: true,
    });
  }

  for (const base of state.baseRows) {
    const key = intradayRowKey(state.store, base);
    if (state.deleted[key]) {
      rows.push({
        ...base,
        rowKey: key,
        rowState: 'deleted',
        dirtyFields: [],
        validation: { valid: true, errors: [], invalidFields: [] },
        isNew: false,
      });
      continue;
    }
    const edited = state.edits[key];
    if (edited) {
      rows.push({
        ...edited,
        rowKey: key,
        rowState: 'edited',
        dirtyFields: getDirtyFields(state.store, base, edited),
        validation: validateIntradayRow(state.store, edited),
        isNew: false,
      });
      continue;
    }
    rows.push({
      ...base,
      rowKey: key,
      rowState: 'clean',
      dirtyFields: [],
      validation: validateIntradayRow(state.store, base),
      isNew: false,
    });
  }

  rows.sort((left, right) => {
    if (state.store === 'broker_daily') {
      return right.displayDate.localeCompare(left.displayDate);
    }
    const leftTime = Number.isFinite(left.timeUs) ? left.timeUs : Number.MAX_SAFE_INTEGER;
    const rightTime = Number.isFinite(right.timeUs) ? right.timeUs : Number.MAX_SAFE_INTEGER;
    if (leftTime !== rightTime) {
      return rightTime - leftTime;
    }
    if (state.store === 'ticks') {
      return (right.sequence ?? -1) - (left.sequence ?? -1);
    }
    return right.rowKey.localeCompare(left.rowKey);
  });

  return rows;
}

export function getIntradayBatchSummary(
  state: IntradayBatchState,
): IntradayBatchSummary {
  const editedCount = Object.keys(state.edits).length;
  const addedCount = Object.keys(state.added).length;
  const deletedCount = Object.keys(state.deleted).length;
  const totalDirty = editedCount + addedCount + deletedCount;

  let invalidCount = 0;
  for (const row of Object.values(state.edits)) {
    if (!validateIntradayRow(state.store, row).valid) {
      invalidCount += 1;
    }
  }
  for (const row of Object.values(state.added)) {
    if (!validateIntradayRow(state.store, row).valid) {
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

export function stageIntradayCellEdit(
  state: IntradayBatchState,
  rowKey: string,
  field: EditableIntradayField,
  rawValue: number | string,
  resolvedOffsetMinutes: number,
): IntradayBatchState {
  const next = cloneSnapshot(state);

  if (next.added[rowKey]) {
    const updated = applyIntradayFieldValue(
      state.store,
      next.added[rowKey],
      field,
      rawValue,
      resolvedOffsetMinutes,
    );
    let nextKey = rowKey;
    if (state.store === 'broker_daily' && field === 'date' && updated.displayDate) {
      nextKey = updated.displayDate;
    } else if (
      (state.store === 'bars_1m' || state.store === 'bars_1s') &&
      field === 'timestamp' &&
      Number.isSafeInteger(updated.timeUs)
    ) {
      nextKey = String(updated.timeUs);
    }
    if (nextKey !== rowKey && !next.added[nextKey]) {
      delete next.added[rowKey];
      next.added[nextKey] = updated;
    } else {
      next.added[rowKey] = updated;
    }
    return pushUndo(state, next);
  }

  const baseMap = getBaseRowMap(state.store, state.baseRows);
  const baseRow = baseMap.get(rowKey);
  if (!baseRow || next.deleted[rowKey]) {
    return state;
  }

  const current = next.edits[rowKey] ?? { ...baseRow };
  const updated = applyIntradayFieldValue(
    state.store,
    current,
    field,
    rawValue,
    resolvedOffsetMinutes,
  );
  if (getDirtyFields(state.store, baseRow, updated).length === 0) {
    if (!next.edits[rowKey]) {
      return state;
    }
    delete next.edits[rowKey];
  } else {
    next.edits[rowKey] = updated;
  }
  return pushUndo(state, next);
}

export function stageIntradayAddRow(
  state: IntradayBatchState,
  newRow: IntradayQuoteRow,
  syntheticId?: string,
): { state: IntradayBatchState; rowKey: string } {
  const next = cloneSnapshot(state);
  let rowKey = intradayRowKey(state.store, newRow, syntheticId);
  if (next.added[rowKey]) {
    rowKey = `${rowKey}:${Date.now()}`;
  }
  next.added[rowKey] = { ...newRow };
  return {
    state: pushUndo(state, next),
    rowKey,
  };
}

export function stageIntradayToggleDeleteKeys(
  state: IntradayBatchState,
  rowKeys: readonly string[],
): IntradayBatchState {
  if (rowKeys.length === 0) {
    return state;
  }
  const baseMap = getBaseRowMap(state.store, state.baseRows);
  const next = cloneSnapshot(state);
  let changed = false;

  for (const key of rowKeys) {
    if (next.added[key]) {
      delete next.added[key];
      changed = true;
      continue;
    }
    if (!baseMap.has(key)) {
      continue;
    }
    if (next.deleted[key]) {
      delete next.deleted[key];
    } else {
      next.deleted[key] = true;
      delete next.edits[key];
    }
    changed = true;
  }

  return changed ? pushUndo(state, next) : state;
}

function roundToScale(value: number, scale: number): number {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return Math.round(value * safeScale) / safeScale;
}

function applyIntradayRowTransform(
  store: IntradayQuoteStoreKind,
  next: IntradayBatchSnapshot,
  baseMap: Map<string, IntradayQuoteRow>,
  key: string,
  transformed: IntradayQuoteRow,
): boolean {
  const withManualFlag: IntradayQuoteRow =
    store === 'bars_1m' || store === 'bars_1s'
      ? { ...transformed, flags: (transformed.flags ?? 0) | BAR_FLAG_MANUAL }
      : transformed;
  if (next.added[key]) {
    if (getDirtyFields(store, next.added[key], withManualFlag).length === 0) {
      return false;
    }
    next.added[key] = withManualFlag;
    return true;
  }
  const baseRow = baseMap.get(key);
  if (!baseRow || next.deleted[key]) {
    return false;
  }
  const current = next.edits[key] ?? baseRow;
  if (getDirtyFields(store, current, withManualFlag).length === 0) {
    return false;
  }
  if (getDirtyFields(store, baseRow, withManualFlag).length === 0) {
    delete next.edits[key];
  } else {
    next.edits[key] = withManualFlag;
  }
  return true;
}

export function stageIntradayScaleKeys(
  state: IntradayBatchState,
  rowKeys: readonly string[],
  options: {
    priceFactor: number;
    scaleVolume: boolean;
    priceScale: number;
    sizeScale: number;
  },
): IntradayBatchState {
  const { priceFactor, scaleVolume, priceScale, sizeScale } = options;
  if (!Number.isFinite(priceFactor) || priceFactor <= 0 || rowKeys.length === 0) {
    return state;
  }
  const baseMap = getBaseRowMap(state.store, state.baseRows);
  const next = cloneSnapshot(state);
  let changed = false;
  const seen = new Set<string>();

  for (const key of rowKeys) {
    if (seen.has(key)) continue;
    seen.add(key);
    const current = next.added[key] ?? (next.deleted[key] ? undefined : next.edits[key] ?? baseMap.get(key));
    if (!current) continue;
    let transformed: IntradayQuoteRow;
    if (state.store === 'ticks') {
      const nextPrice = roundToScale((current.price ?? 0) * priceFactor, priceScale);
      const nextSize = scaleVolume
        ? Math.max(0, roundToScale((current.size ?? 0) / priceFactor, sizeScale))
        : current.size;
      transformed = { ...current, price: nextPrice, size: nextSize };
    } else {
      const nextVolume = scaleVolume
        ? Math.max(0, roundToScale((current.volume ?? 0) / priceFactor, sizeScale))
        : current.volume;
      transformed = {
        ...current,
        open: roundToScale((current.open ?? 0) * priceFactor, priceScale),
        high: roundToScale((current.high ?? 0) * priceFactor, priceScale),
        low: roundToScale((current.low ?? 0) * priceFactor, priceScale),
        close: roundToScale((current.close ?? 0) * priceFactor, priceScale),
        volume: nextVolume,
      };
    }
    if (applyIntradayRowTransform(state.store, next, baseMap, key, transformed)) {
      changed = true;
    }
  }

  return changed ? pushUndo(state, next) : state;
}

export function stageIntradayClampKeys(
  state: IntradayBatchState,
  rowKeys: readonly string[],
): IntradayBatchState {
  if (state.store === 'ticks' || rowKeys.length === 0) {
    return state;
  }
  const baseMap = getBaseRowMap(state.store, state.baseRows);
  const next = cloneSnapshot(state);
  let changed = false;
  const seen = new Set<string>();

  for (const key of rowKeys) {
    if (seen.has(key)) continue;
    seen.add(key);
    const current = next.added[key] ?? (next.deleted[key] ? undefined : next.edits[key] ?? baseMap.get(key));
    if (!current) continue;
    const o = current.open ?? 0;
    const h = current.high ?? 0;
    const l = current.low ?? 0;
    const c = current.close ?? 0;
    const nextHigh = Math.max(o, h, l, c);
    const nextLow = Math.min(o, h, l, c);
    if (nextHigh === h && nextLow === l) continue;
    const transformed: IntradayQuoteRow = {
      ...current,
      high: nextHigh,
      low: nextLow,
    };
    if (applyIntradayRowTransform(state.store, next, baseMap, key, transformed)) {
      changed = true;
    }
  }

  return changed ? pushUndo(state, next) : state;
}

function isValidIntradayNeighbor(
  store: IntradayQuoteStoreKind,
  row: StagedIntradayRow,
): boolean {
  if (row.rowState === 'deleted') {
    return false;
  }
  if (store === 'ticks') {
    return typeof row.price === 'number' && Number.isFinite(row.price) && row.price > 0;
  }
  return (
    typeof row.open === 'number' && Number.isFinite(row.open) && row.open > 0 &&
    typeof row.high === 'number' && Number.isFinite(row.high) && row.high > 0 &&
    typeof row.low === 'number' && Number.isFinite(row.low) && row.low > 0 &&
    typeof row.close === 'number' && Number.isFinite(row.close) && row.close > 0
  );
}

export function stageIntradayInterpolateKeys(
  state: IntradayBatchState,
  rowKeys: readonly string[],
  priceScale: number,
): IntradayBatchState {
  if (rowKeys.length === 0) {
    return state;
  }
  const targetSet = new Set(rowKeys);
  const chronological = getMergedStagedIntradayRows(state)
    .slice()
    .sort((left, right) => {
      if (state.store === 'broker_daily') {
        return left.displayDate.localeCompare(right.displayDate);
      }
      if (left.timeUs !== right.timeUs) {
        return left.timeUs - right.timeUs;
      }
      return (left.sequence ?? -1) - (right.sequence ?? -1);
    });
  const baseMap = getBaseRowMap(state.store, state.baseRows);
  const next = cloneSnapshot(state);
  let changed = false;

  for (let idx = 0; idx < chronological.length; idx += 1) {
    const row = chronological[idx];
    if (!targetSet.has(row.rowKey) || row.rowState === 'deleted') {
      continue;
    }
    let prevIdx = -1;
    for (let j = idx - 1; j >= 0; j -= 1) {
      if (!targetSet.has(chronological[j].rowKey) && isValidIntradayNeighbor(state.store, chronological[j])) {
        prevIdx = j;
        break;
      }
    }
    let nextIdx = -1;
    for (let j = idx + 1; j < chronological.length; j += 1) {
      if (!targetSet.has(chronological[j].rowKey) && isValidIntradayNeighbor(state.store, chronological[j])) {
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
    const lerp = (a: number, b: number) => roundToScale(a + (b - a) * ratio, priceScale);

    const transformed: IntradayQuoteRow =
      state.store === 'ticks'
        ? { ...row, price: lerp(prev.price ?? 0, after.price ?? 0) }
        : (() => {
            const open = lerp(prev.open ?? 0, after.open ?? 0);
            const close = lerp(prev.close ?? 0, after.close ?? 0);
            const rawHigh = lerp(prev.high ?? 0, after.high ?? 0);
            const rawLow = lerp(prev.low ?? 0, after.low ?? 0);
            return {
              ...row,
              open,
              close,
              high: Math.max(open, close, rawHigh, rawLow),
              low: Math.min(open, close, rawHigh, rawLow),
            };
          })();
    if (applyIntradayRowTransform(state.store, next, baseMap, row.rowKey, transformed)) {
      changed = true;
    }
  }

  return changed ? pushUndo(state, next) : state;
}

export function undoIntradayBatchChange(
  state: IntradayBatchState,
): IntradayBatchState {
  if (state.undoStack.length === 0) {
    return state;
  }
  const previous = state.undoStack[state.undoStack.length - 1];
  const undoStack = state.undoStack.slice(0, -1);
  const redoSnapshot = cloneSnapshot(state);
  return {
    store: state.store,
    baseRows: state.baseRows,
    ...cloneSnapshot(previous),
    undoStack,
    redoStack: [...state.redoStack, redoSnapshot],
  };
}

export function redoIntradayBatchChange(
  state: IntradayBatchState,
): IntradayBatchState {
  if (state.redoStack.length === 0) {
    return state;
  }
  const nextSnapshot = state.redoStack[state.redoStack.length - 1];
  const redoStack = state.redoStack.slice(0, -1);
  const undoSnapshot = cloneSnapshot(state);
  return {
    store: state.store,
    baseRows: state.baseRows,
    ...cloneSnapshot(nextSnapshot),
    undoStack: [...state.undoStack, undoSnapshot],
    redoStack,
  };
}

export function discardIntradayBatchChanges(
  state: IntradayBatchState,
): IntradayBatchState {
  if (
    Object.keys(state.edits).length === 0 &&
    Object.keys(state.added).length === 0 &&
    Object.keys(state.deleted).length === 0
  ) {
    return state;
  }
  return createIntradayBatchState(state.store, state.baseRows);
}

function toUpsertRow(
  store: IntradayQuoteStoreKind,
  row: IntradayQuoteRow,
  isNew: boolean,
  baseRow?: IntradayQuoteRow,
): IntradayQuoteUpsertRow {
  if (store === 'ticks') {
    return {
      timeUs: row.timeUs,
      price: row.price,
      size: row.size,
      sequence: isNew ? null : (baseRow?.sequence ?? row.sequence ?? null),
      side: row.side ?? 'UNKNOWN',
    };
  }
  if (store === 'broker_daily') {
    return {
      timeUs: row.timeUs,
      date: row.displayDate,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume ?? 0,
      openInterest: row.openInterest ?? 0,
    };
  }
  return {
    timeUs: row.timeUs,
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    volume: row.volume ?? 0,
    openInterest: row.openInterest ?? 0,
    tradeCount: row.tradeCount ?? 0,
    flags: isNew ? BAR_FLAG_MANUAL : (row.flags | BAR_FLAG_MANUAL),
  };
}

export function buildIntradayBatchMutationRequest(
  exchange: string,
  symbol: string,
  store: IntradayQuoteStoreKind,
  state: IntradayBatchState,
  overwriteManualBars: boolean,
): BatchIntradayQuoteMutationRequest {
  const baseMap = getBaseRowMap(store, state.baseRows);
  const upserts: IntradayQuoteUpsertRow[] = [];
  const deletes: IntradayQuoteDeleteKey[] = [];

  for (const [key, row] of Object.entries(state.edits)) {
    upserts.push(toUpsertRow(store, row, false, baseMap.get(key)));
  }
  for (const row of Object.values(state.added)) {
    upserts.push(toUpsertRow(store, row, true));
  }
  for (const key of Object.keys(state.deleted)) {
    const base = baseMap.get(key);
    if (!base) continue;
    deletes.push({
      timeUs: base.timeUs,
      sequence: store === 'ticks' ? (base.sequence ?? null) : null,
      date: store === 'broker_daily' ? base.displayDate : null,
    });
  }

  return {
    exchange,
    symbol,
    store,
    upserts,
    deletes,
    overwriteManualBars,
  };
}
