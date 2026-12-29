import type { IntradayHistoryBar, IntradayHistoryResult } from './types';

// IEOD-01 I5: the response of `get_intraday_history_raw`, written by
// `encode_intraday_history_page` in src-tauri-shell/src/database/intraday_history.rs.
//
// Header (24 bytes): `IBPI`, version (2 bytes), row size (2), bar count (4),
// header size (4), metadata length (4), offset of the first row (4).
// Then the metadata as JSON, then one 72-byte row per bar: start and end
// (8 bytes each, signed), open, high, low, close (8 each, signed), volume and
// open interest (8 each, unsigned), trade count and flags (4 each, unsigned).
// Every number is little-endian. Prices and sizes arrive as the stored whole
// numbers and are divided here by the page's price scale and size scale. A
// Renko brick has its number in place of the open interest.

export const INTRADAY_HISTORY_ROW_BYTES = 72;
const HEADER_BYTES = 24;
const MAGIC = 0x49425049; // "IBPI"
const VERSION = 1;

type Metadata = Omit<IntradayHistoryResult, 'bars'> & { version: number; barCount: number };

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isScale(value: unknown): value is number | null {
  return value === null || (isCount(value) && value > 0);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isRenko(value: unknown): value is { boxSize: number | null } {
  return typeof value === 'object' && value !== null && isScale((value as Record<string, unknown>).boxSize);
}

function isMetadata(value: unknown, count: number): value is Metadata {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  const filter = data.spikeFilter as Record<string, unknown> | null | undefined;
  const page = data.historyPage as Record<string, unknown> | null | undefined;
  return data.version === VERSION
    && data.barCount === count
    && isText(data.requestedSymbol)
    && isText(data.requestedExchange)
    && isText(data.timeFrame)
    && (data.source === 'ticks' || data.source === 'minuteBars')
    && isScale(data.priceScale)
    && isScale(data.sizeScale)
    && (data.finestTimeFrame === null || isText(data.finestTimeFrame))
    && typeof filter === 'object' && filter !== null
    && isText(filter.setting)
    && isCount(filter.barsAffected)
    && (filter.tradesLeftOut === null || isCount(filter.tradesLeftOut))
    && (filter.barsDropped === null || isCount(filter.barsDropped))
    && isCount(data.recordsRead)
    && isCount(data.barMonthsNotCurrent)
    && (data.renko === undefined || isRenko(data.renko))
    && typeof page === 'object' && page !== null
    && page.version === VERSION
    && (page.nextBefore === null || isText(page.nextBefore))
    && (page.stoppedBy === 'end' || page.stoppedBy === 'bars' || page.stoppedBy === 'records')
    // A page that ended the range has no continuation, and any other page has one.
    && (page.stoppedBy === 'end') === (page.nextBefore === null);
}

function safeInteger(value: bigint, field: string, bar: number): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new Error(`Intraday history ${field} at bar ${bar} exceeds the safe integer range.`);
  }
  return number;
}

export function decodeIntradayHistory(buffer: ArrayBuffer): IntradayHistoryResult {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < HEADER_BYTES) {
    throw new Error('Missing or truncated intraday history header.');
  }
  const view = new DataView(buffer);
  if (view.getUint32(0) !== MAGIC || view.getUint16(4, true) !== VERSION
    || view.getUint16(6, true) !== INTRADAY_HISTORY_ROW_BYTES) {
    throw new Error('Unsupported intraday history signature, version or record size.');
  }
  const count = view.getUint32(8, true);
  const metadataOffset = view.getUint32(12, true);
  const metadataLength = view.getUint32(16, true);
  const barsOffset = view.getUint32(20, true);
  if (metadataOffset !== HEADER_BYTES || metadataLength === 0
    || metadataOffset + metadataLength !== barsOffset
    || barsOffset + count * INTRADAY_HISTORY_ROW_BYTES !== buffer.byteLength) {
    throw new Error('Invalid intraday history offsets or record count.');
  }
  let metadata: unknown;
  try {
    metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true })
      .decode(new Uint8Array(buffer, metadataOffset, metadataLength)));
  } catch {
    throw new Error('Invalid intraday history metadata.');
  }
  if (!isMetadata(metadata, count)) {
    throw new Error('Invalid intraday history metadata.');
  }
  const { priceScale, sizeScale } = metadata;
  if (count > 0 && (priceScale === null || sizeScale === null)) {
    throw new Error('Intraday history bars arrived without their price and size scales.');
  }
  const price = priceScale ?? 1;
  const size = sizeScale ?? 1;
  const bars: IntradayHistoryBar[] = new Array(count);
  for (let index = 0; index < count; index += 1) {
    const offset = barsOffset + index * INTRADAY_HISTORY_ROW_BYTES;
    const at = index + 1;
    const startUs = safeInteger(view.getBigInt64(offset, true), 'start', at);
    const endUs = safeInteger(view.getBigInt64(offset + 8, true), 'end', at);
    if (endUs < startUs || (index > 0 && startUs < (bars[index - 1]?.startUs ?? startUs))) {
      throw new Error(`Invalid or unordered intraday history time at bar ${at}.`);
    }
    bars[index] = {
      startUs,
      endUs,
      open: safeInteger(view.getBigInt64(offset + 16, true), 'open', at) / price,
      high: safeInteger(view.getBigInt64(offset + 24, true), 'high', at) / price,
      low: safeInteger(view.getBigInt64(offset + 32, true), 'low', at) / price,
      close: safeInteger(view.getBigInt64(offset + 40, true), 'close', at) / price,
      volume: safeInteger(view.getBigUint64(offset + 48, true), 'volume', at) / size,
      openInterest: safeInteger(view.getBigUint64(offset + 56, true), 'open interest', at) / (metadata.renko ? 1 : size),
      tradeCount: view.getUint32(offset + 64, true),
      flags: view.getUint32(offset + 68, true),
    };
  }
  return {
    requestedSymbol: metadata.requestedSymbol,
    requestedExchange: metadata.requestedExchange,
    timeFrame: metadata.timeFrame,
    source: metadata.source,
    priceScale,
    sizeScale,
    finestTimeFrame: metadata.finestTimeFrame,
    spikeFilter: {
      setting: metadata.spikeFilter.setting,
      barsAffected: metadata.spikeFilter.barsAffected,
      tradesLeftOut: metadata.spikeFilter.tradesLeftOut,
      barsDropped: metadata.spikeFilter.barsDropped,
    },
    recordsRead: metadata.recordsRead,
    barMonthsNotCurrent: metadata.barMonthsNotCurrent,
    ...(metadata.renko
      ? { renko: { boxSize: metadata.renko.boxSize === null ? null : metadata.renko.boxSize / price } }
      : {}),
    historyPage: {
      version: 1,
      nextBefore: metadata.historyPage.nextBefore,
      stoppedBy: metadata.historyPage.stoppedBy,
    },
    bars,
  };
}
