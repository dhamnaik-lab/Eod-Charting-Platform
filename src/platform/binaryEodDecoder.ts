import type { EodDataResult, EodRow } from './types';

export const BINARY_EOD_ROW_BYTES = 64;
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  const len = clean.length;
  if (len === 0) return new Uint8Array(0);
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const outLen = ((len * 3) >> 2) - pad;
  const out = new Uint8Array(outLen);
  let outIdx = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = B64_CHARS.indexOf(clean[i] ?? 'A');
    const c1 = B64_CHARS.indexOf(clean[i + 1] ?? 'A');
    const c2 = B64_CHARS.indexOf(clean[i + 2] ?? 'A');
    const c3 = B64_CHARS.indexOf(clean[i + 3] ?? 'A');
    const n = (Math.max(0, c0) << 18) | (Math.max(0, c1) << 12) | (Math.max(0, c2) << 6) | Math.max(0, c3);
    if (outIdx < outLen) out[outIdx++] = (n >> 16) & 0xff;
    if (outIdx < outLen) out[outIdx++] = (n >> 8) & 0xff;
    if (outIdx < outLen) out[outIdx++] = n & 0xff;
  }
  return out;
}

export function encodeBinaryEodBars(rows: EodRow[]): string {
  const buf = new ArrayBuffer(rows.length * BINARY_EOD_ROW_BYTES);
  const view = new DataView(buf);
  rows.forEach((r, idx) => {
    const off = idx * BINARY_EOD_ROW_BYTES;
    const ymd = Number(r.date.replace(/-/g, '')) || 0;
    const hasPrev = typeof r.prevClose === 'number' && Number.isFinite(r.prevClose);
    view.setUint32(off, ymd, true);
    view.setUint32(off + 4, hasPrev ? 1 : 0, true);
    view.setFloat64(off + 8, r.open, true);
    view.setFloat64(off + 16, r.high, true);
    view.setFloat64(off + 24, r.low, true);
    view.setFloat64(off + 32, r.close, true);
    view.setFloat64(off + 40, hasPrev ? (r.prevClose ?? 0) : 0, true);
    view.setFloat64(off + 48, r.volume, true);
    view.setFloat64(off + 56, 0, true);
  });
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = i + 1 < bytes.length ? (bytes[i + 1] ?? 0) : 0;
    const b2 = i + 2 < bytes.length ? (bytes[i + 2] ?? 0) : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += B64_CHARS[(n >> 18) & 63];
    out += B64_CHARS[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64_CHARS[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64_CHARS[n & 63] : '=';
  }
  return out;
}

export function decodeBinaryEodBars(barsB64: string, barCount: number, includeOpenInterest = false): EodRow[] {
  const paddingStart = barsB64.indexOf('=');
  if (!Number.isSafeInteger(barCount) || barCount < 0
    || barsB64.length % 4 !== 0
    || /[^A-Za-z0-9+/=]/.test(barsB64)
    || (paddingStart >= 0 && (paddingStart < barsB64.length - 2
      || !['=', '=='].includes(barsB64.slice(paddingStart))))) {
    throw new Error('Invalid binary chart data envelope.');
  }
  const bytes = decodeBase64ToBytes(barsB64);
  if (bytes.byteLength !== barCount * BINARY_EOD_ROW_BYTES) {
    throw new Error(`Incomplete binary chart data: expected ${barCount} bars (${barCount * BINARY_EOD_ROW_BYTES} bytes), received ${bytes.byteLength} bytes.`);
  }
  return decodeRows(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), barCount, false, includeOpenInterest);
}

function readSafeInt64(view: DataView, offset: number, field: string): number {
  const value = Number(view.getBigInt64(offset, true));
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Raw chart ${field} exceeds the safe integer range.`);
  }
  return value;
}

function decodeRows(view: DataView, count: number, raw: boolean, includeOpenInterest: boolean): EodRow[] {
  const rows: EodRow[] = new Array(count);

  for (let i = 0; i < count; i += 1) {
    const off = i * BINARY_EOD_ROW_BYTES;
    const ymd = view.getUint32(off, true);
    const flags = view.getUint32(off + 4, true);
    if (raw && flags > 1) {
      throw new Error(`Invalid raw chart flags at bar ${i + 1}.`);
    }
    const y = Math.floor(ymd / 10000);
    const m = Math.floor((ymd % 10000) / 100);
    const d = ymd % 100;
    const calendarDate = new Date(0);
    calendarDate.setUTCFullYear(y, m - 1, d);
    if (y < 1 || y > 9999 || calendarDate.getUTCFullYear() !== y
      || calendarDate.getUTCMonth() !== m - 1 || calendarDate.getUTCDate() !== d
      || (i > 0 && ymd <= view.getUint32(off - BINARY_EOD_ROW_BYTES, true))) {
      throw new Error(`Invalid or unordered binary chart date at bar ${i + 1}.`);
    }
    const date = String(y).padStart(4, '0') + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
    const row: EodRow = {
      date,
      open: view.getFloat64(off + 8, true),
      high: view.getFloat64(off + 16, true),
      low: view.getFloat64(off + 24, true),
      close: view.getFloat64(off + 32, true),
      volume: raw ? readSafeInt64(view, off + 48, 'volume') : view.getFloat64(off + 48, true),
    };
    if (includeOpenInterest) {
      row.openInterest = raw ? readSafeInt64(view, off + 56, 'open interest') : view.getFloat64(off + 56, true);
    }
    if ((flags & 1) !== 0) {
      row.prevClose = view.getFloat64(off + 40, true);
    }
    if (![row.open, row.high, row.low, row.close, row.volume].every(Number.isFinite)
      || (row.prevClose !== undefined && !Number.isFinite(row.prevClose))
      || (row.openInterest !== undefined && !Number.isFinite(row.openInterest))) {
      throw new Error(`Non-finite binary chart value at bar ${i + 1}.`);
    }
    rows[i] = row;
  }
  return rows;
}

const RAW_HEADER_BYTES = 24;

export function decodeRawEodData(buffer: ArrayBuffer): EodDataResult {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < RAW_HEADER_BYTES) {
    throw new Error('Missing or truncated raw chart data header.');
  }
  const view = new DataView(buffer);
  if (view.getUint32(0) !== 0x454f4449 || view.getUint16(4, true) !== 1
    || view.getUint16(6, true) !== BINARY_EOD_ROW_BYTES) {
    throw new Error('Unsupported raw chart data signature, version or record size.');
  }
  const count = view.getUint32(8, true);
  const metadataOffset = view.getUint32(12, true);
  const metadataLength = view.getUint32(16, true);
  const barsOffset = view.getUint32(20, true);
  if (metadataOffset !== RAW_HEADER_BYTES || metadataLength === 0
    || metadataOffset + metadataLength !== barsOffset
    || barsOffset + count * BINARY_EOD_ROW_BYTES !== buffer.byteLength) {
    throw new Error('Invalid raw chart data offsets or record count.');
  }
  const metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true })
    .decode(new Uint8Array(buffer, metadataOffset, metadataLength))) as Omit<EodDataResult, 'bars'> & { barCount: number };
  if (metadata?.barCount !== count || typeof metadata.requestedSymbol !== 'string'
    || typeof metadata.requestedExchange !== 'string' || typeof metadata.adjusted !== 'boolean'
    || typeof metadata.includeDividendAdjustments !== 'boolean'
    || typeof metadata.includeRightsAdjustments !== 'boolean' || !Array.isArray(metadata.events)
    || (metadata.instrument !== null && (typeof metadata.instrument !== 'object' || Array.isArray(metadata.instrument)))) {
    throw new Error('Invalid raw chart data metadata.');
  }
  return {
    requestedSymbol: metadata.requestedSymbol,
    requestedExchange: metadata.requestedExchange,
    adjusted: metadata.adjusted,
    includeDividendAdjustments: metadata.includeDividendAdjustments,
    includeRightsAdjustments: metadata.includeRightsAdjustments,
    instrument: metadata.instrument,
    events: metadata.events,
    ...(metadata.builtDaily ? { builtDaily: metadata.builtDaily } : {}),
    ...(metadata.historyPage !== undefined ? { historyPage: metadata.historyPage } : {}),
    bars: decodeRows(new DataView(buffer, barsOffset), count, true, true),
  };
}
