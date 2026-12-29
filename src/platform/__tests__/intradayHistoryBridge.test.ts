import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeIntradayHistory, INTRADAY_HISTORY_ROW_BYTES } from '../intradayHistoryDecoder';
import type { IntradayHistoryBar, IntradayHistoryInput } from '../types';

// IEOD-01 I5: the chart side of `get_intraday_history_raw`.

const mock = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); vi.resetModules(); });

// The expected bars shared with the Rust tests of
// src-tauri-shell/src/database/intraday_history.rs. Its last line holds the
// bytes the Rust encoder wrote for one of its cases.
const EXPECTED_PATH = 'src-tauri-shell/src/database/fixtures/intraday_history_expected.txt';
const expected = readFileSync(resolve(process.cwd(), EXPECTED_PATH), 'utf8').split('\n');

function rustEnvelope(): { label: string; buffer: ArrayBuffer } {
  const lines = expected.filter((line) => line.startsWith('envelope '));
  expect(lines).toHaveLength(1);
  const words = (lines[0] ?? '').split(' ');
  const hex = words[words.length - 1] ?? '';
  expect(hex).toMatch(/^([0-9a-f]{2})+$/);
  const bytes = Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
  return { label: words.slice(1, -1).join(' '), buffer: bytes.buffer };
}

/** The `bar` lines of one case, as the stored whole numbers. */
function expectedBars(label: string): bigint[][] {
  const start = expected.indexOf(`case ${label}`);
  expect(start).toBeGreaterThanOrEqual(0);
  const rows: bigint[][] = [];
  for (const line of expected.slice(start + 1)) {
    if (line.startsWith('case ') || line.startsWith('envelope ')) break;
    if (line.startsWith('bar ')) rows.push(line.split(' ').slice(1).map((word) => BigInt(word)));
  }
  return rows;
}

interface Row {
  startUs: bigint; endUs: bigint; open: bigint; high: bigint; low: bigint; close: bigint;
  volume: bigint; openInterest: bigint; tradeCount: number; flags: number;
}

const SECOND = 1_000_000n;
const OCT_1 = 1_790_812_800_000_000n;
const rows: Row[] = [
  { startUs: OCT_1 + 1n, endUs: OCT_1 + 999_999n, open: 12_345_678_901n, high: 12_400_000_000n,
    low: 12_300_000_001n, close: 12_399_999_999n, volume: 1_500n, openInterest: 0n, tradeCount: 3, flags: 1 },
  { startUs: OCT_1 + SECOND, endUs: OCT_1 + SECOND, open: -50_000_000n, high: -50_000_000n,
    low: -50_000_000n, close: -50_000_000n, volume: 250n, openInterest: 7_000n, tradeCount: 1, flags: 9 },
];

function metadataOf(count: number, changes: Record<string, unknown> = {}) {
  return {
    version: 1, requestedSymbol: 'ABC', requestedExchange: 'XCH', timeFrame: '3t', source: 'ticks',
    barCount: count, priceScale: 100_000_000, sizeScale: 1_000, finestTimeFrame: '1t',
    spikeFilter: { setting: '100bp', barsAffected: 1, tradesLeftOut: 2, barsDropped: 1 },
    recordsRead: 54, barMonthsNotCurrent: 0,
    historyPage: { version: 1, nextBefore: '1:3t:0a1b2c3d:1790812800000000:7', stoppedBy: 'bars' },
    ...changes,
  };
}

function page(selected: Row[] = rows, changes: Record<string, unknown> = {}) {
  const metadata = new TextEncoder().encode(JSON.stringify(metadataOf(selected.length, changes)));
  const offset = 24 + metadata.length;
  const buffer = new ArrayBuffer(offset + selected.length * INTRADAY_HISTORY_ROW_BYTES);
  const view = new DataView(buffer);
  view.setUint32(0, 0x49425049);
  view.setUint16(4, 1, true);
  view.setUint16(6, INTRADAY_HISTORY_ROW_BYTES, true);
  view.setUint32(8, selected.length, true);
  view.setUint32(12, 24, true);
  view.setUint32(16, metadata.length, true);
  view.setUint32(20, offset, true);
  new Uint8Array(buffer, 24, metadata.length).set(metadata);
  selected.forEach((row, index) => {
    const at = offset + index * INTRADAY_HISTORY_ROW_BYTES;
    view.setBigInt64(at, row.startUs, true);
    view.setBigInt64(at + 8, row.endUs, true);
    view.setBigInt64(at + 16, row.open, true);
    view.setBigInt64(at + 24, row.high, true);
    view.setBigInt64(at + 32, row.low, true);
    view.setBigInt64(at + 40, row.close, true);
    view.setBigUint64(at + 48, row.volume, true);
    view.setBigUint64(at + 56, row.openInterest, true);
    view.setUint32(at + 64, row.tradeCount, true);
    view.setUint32(at + 68, row.flags, true);
  });
  return { buffer, view, offset };
}

async function api() {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  return (await import('../tauriDesktop')).getTauriDesktopApi()!;
}

describe('IEOD-01 I5 intraday history response', () => {
  it('reads the bytes the Rust encoder wrote, bar for bar', () => {
    const { label, buffer } = rustEnvelope();
    expect(label).toBe('abc utc 100bp 3m');
    const stored = expectedBars(label);
    expect(stored).toHaveLength(4);
    const result = decodeIntradayHistory(buffer);
    const { bars, ...metadata } = result;
    expect(metadata).toEqual({
      requestedSymbol: 'ABC', requestedExchange: 'XCH', timeFrame: '3m', source: 'minuteBars',
      priceScale: 100_000_000, sizeScale: 1_000, finestTimeFrame: '1t',
      spikeFilter: { setting: '100bp', barsAffected: 1, tradesLeftOut: null, barsDropped: null },
      recordsRead: 5, barMonthsNotCurrent: 0,
      historyPage: { version: 1, nextBefore: null, stoppedBy: 'end' },
    });
    expect(bars).toEqual(stored.map((row): IntradayHistoryBar => ({
      startUs: Number(row[0]), endUs: Number(row[1]),
      open: Number(row[2]) / 1e8, high: Number(row[3]) / 1e8,
      low: Number(row[4]) / 1e8, close: Number(row[5]) / 1e8,
      volume: Number(row[6]) / 1e3, openInterest: Number(row[7]) / 1e3,
      tradeCount: Number(row[8]), flags: Number(row[9]),
    })));
    // Hand-checked: the first three minutes of the hand-made case.
    expect(bars[0]).toEqual({
      startUs: 1_790_812_800_000_000, endUs: 1_790_812_980_000_000,
      open: 100, high: 101, low: 100, close: 100.6,
      volume: 5.5, openInterest: 0, tradeCount: 5, flags: 9,
    });
  });

  it('keeps exact microseconds, every field and the continuation', () => {
    const result = decodeIntradayHistory(page().buffer);
    expect(result.bars).toEqual([
      { startUs: 1_790_812_800_000_001, endUs: 1_790_812_800_999_999,
        open: 123.45678901, high: 124, low: 123.00000001, close: 123.99999999,
        volume: 1.5, openInterest: 0, tradeCount: 3, flags: 1 },
      { startUs: 1_790_812_801_000_000, endUs: 1_790_812_801_000_000,
        open: -0.5, high: -0.5, low: -0.5, close: -0.5,
        volume: 0.25, openInterest: 7, tradeCount: 1, flags: 9 },
    ]);
    expect(result.historyPage).toEqual({
      version: 1, nextBefore: '1:3t:0a1b2c3d:1790812800000000:7', stoppedBy: 'bars',
    });
    expect(result.spikeFilter).toEqual({ setting: '100bp', barsAffected: 1, tradesLeftOut: 2, barsDropped: 1 });
    expect(result.recordsRead).toBe(54);
  });

  it('reads Renko bricks with their numbers and the box size of the newest day', () => {
    const bricks = rows.map((row, index) => ({ ...row, openInterest: BigInt(index + 7), flags: index === 0 ? 1 : 65_537 }));
    const result = decodeIntradayHistory(page(bricks, { renko: { boxSize: 2_500_000_000 } }).buffer);
    expect(result.renko).toEqual({ boxSize: 25 });
    expect(result.bars.map((bar) => [bar.openInterest, bar.volume, bar.flags])).toEqual([[7, 1.5, 1], [8, 0.25, 65_537]]);
    expect(decodeIntradayHistory(page(bricks, { renko: { boxSize: null } }).buffer).renko).toEqual({ boxSize: null });
    expect('renko' in decodeIntradayHistory(page().buffer)).toBe(false);
  });

  it('reads a page with no bar, with and without a continuation', () => {
    const waiting = decodeIntradayHistory(page([], {
      historyPage: { version: 1, nextBefore: '1:1s:0a1b2c3d:1790812800000000:0', stoppedBy: 'records' },
    }).buffer);
    expect(waiting.bars).toEqual([]);
    expect(waiting.historyPage.stoppedBy).toBe('records');
    expect(waiting.historyPage.nextBefore).toBe('1:1s:0a1b2c3d:1790812800000000:0');
    const nothing = decodeIntradayHistory(page([], {
      priceScale: null, sizeScale: null, finestTimeFrame: null, recordsRead: 0,
      historyPage: { version: 1, nextBefore: null, stoppedBy: 'end' },
    }).buffer);
    expect(nothing.bars).toEqual([]);
    expect(nothing.priceScale).toBeNull();
    expect(nothing.finestTimeFrame).toBeNull();
  });

  it('refuses a damaged header, length or offset', () => {
    expect(() => decodeIntradayHistory(new ArrayBuffer(23))).toThrow(/header/);
    for (const change of [
      (view: DataView) => view.setUint32(0, 0x454f4449), // the daily chart's signature
      (view: DataView) => view.setUint16(4, 2, true),
      (view: DataView) => view.setUint16(6, 64, true),
    ]) {
      const { buffer, view } = page();
      change(view);
      expect(() => decodeIntradayHistory(buffer)).toThrow(/signature, version or record size/);
    }
    for (const change of [
      (view: DataView) => view.setUint32(8, 3, true),
      (view: DataView) => view.setUint32(12, 28, true),
      (view: DataView) => view.setUint32(16, view.getUint32(16, true) - 1, true),
      (view: DataView) => view.setUint32(20, view.getUint32(20, true) + 1, true),
    ]) {
      const { buffer, view } = page();
      change(view);
      expect(() => decodeIntradayHistory(buffer)).toThrow(/offsets or record count/);
    }
    const { buffer } = page();
    expect(() => decodeIntradayHistory(buffer.slice(0, buffer.byteLength - 1))).toThrow(/offsets or record count/);
    expect(() => decodeIntradayHistory(buffer.slice(0, buffer.byteLength - INTRADAY_HISTORY_ROW_BYTES)))
      .toThrow(/offsets or record count/);
  });

  it.each([
    ['another version', { version: 2 }],
    ['another bar count', { barCount: 1 }],
    ['no symbol', { requestedSymbol: '' }],
    ['an unknown source', { source: 'dailyFile' }],
    ['a price scale of zero', { priceScale: 0 }],
    ['a size scale that is no whole number', { sizeScale: 1.5 }],
    ['no spike filter', { spikeFilter: null }],
    ['a negative count', { spikeFilter: { setting: 'off', barsAffected: -1, tradesLeftOut: 0, barsDropped: 0 } }],
    ['records read as text', { recordsRead: '54' }],
    ['no page info', { historyPage: undefined }],
    ['an unknown stop', { historyPage: { version: 1, nextBefore: 'x', stoppedBy: 'time' } }],
    ['a full page with no continuation', { historyPage: { version: 1, nextBefore: null, stoppedBy: 'bars' } }],
    ['an ended range with a continuation', { historyPage: { version: 1, nextBefore: 'x', stoppedBy: 'end' } }],
    ['bars without scales', { priceScale: null, sizeScale: null }],
    ['a box size of zero', { renko: { boxSize: 0 } }],
    ['no box size', { renko: {} }],
  ])('refuses metadata with %s', (_name, changes) => {
    expect(() => decodeIntradayHistory(page(rows, changes).buffer)).toThrow(/metadata|scales/);
  });

  it('refuses metadata that is no JSON object', () => {
    const { buffer, view } = page();
    view.setUint8(24, 0xff);
    expect(() => decodeIntradayHistory(buffer)).toThrow(/metadata/);
  });

  it('refuses times it cannot hold exactly, and bars out of order', () => {
    const unsafe = 2n ** 53n;
    expect(() => decodeIntradayHistory(page([{ ...rows[0]!, endUs: unsafe }]).buffer)).toThrow(/end at bar 1/);
    expect(() => decodeIntradayHistory(page([rows[0]!, { ...rows[1]!, volume: unsafe }]).buffer))
      .toThrow(/volume at bar 2/);
    expect(() => decodeIntradayHistory(page([rows[1]!, rows[0]!]).buffer)).toThrow(/unordered/);
    expect(() => decodeIntradayHistory(page([{ ...rows[0]!, endUs: rows[0]!.startUs - 1n }]).buffer))
      .toThrow(/unordered/);
    // Two tick bars can start in the same microsecond.
    const same = decodeIntradayHistory(page([rows[1]!, rows[1]!]).buffer);
    expect(same.bars).toHaveLength(2);
    expect(Number.MAX_SAFE_INTEGER).toBeGreaterThan(Number(unsafe) - 2);
  });
});

describe('IEOD-01 I5 intraday history bridge', () => {
  const input: IntradayHistoryInput = {
    version: 1, symbol: 'ABC', exchange: 'XCH', timeFrame: '3t',
    fromUs: 1_790_812_800_000_000, toUs: 1_790_899_200_000_000, limit: 4096,
  };

  it('asks for Renko bricks only when a chart shows them', async () => {
    mock.invoke.mockResolvedValue(page().buffer);
    const bridge = await api();
    await bridge.getIntradayHistory({ ...input, renko: { size: 'points', value: '25' } });
    expect(mock.invoke).toHaveBeenLastCalledWith('get_intraday_history_raw', { input: { ...input, renko: { size: 'points', value: '25' } } });
    await bridge.getIntradayHistory(input);
    expect(mock.invoke).toHaveBeenLastCalledWith('get_intraday_history_raw', { input });
  });

  it('reads the newest bars of a running feed as such a page, or none', async () => {
    const input = { databasePath: 'E:\\Live', exchange: 'NSE', symbol: 'TCS', timeFrame: '5s' };
    mock.invoke.mockResolvedValue(new ArrayBuffer(0));
    expect(await (await api()).getLiveChartBars(input)).toBeNull();
    expect(mock.invoke).toHaveBeenLastCalledWith('get_live_chart_bars_raw', { input });
    mock.invoke.mockResolvedValue(page().buffer);
    expect((await (await api()).getLiveChartBars(input))?.bars).toBeDefined();
    const { timeFrame: _none, ...day } = input;
    mock.invoke.mockResolvedValue(null);
    expect(await (await api()).getLiveDayBar(day)).toBeNull();
    expect(mock.invoke).toHaveBeenLastCalledWith('get_live_day_bar', { input: day });
  });

  it('sends one read command with the fields of the contract and nothing else', async () => {
    mock.invoke.mockResolvedValue(page().buffer);
    const desktop = await api();
    const first = await desktop.getIntradayHistory(input);
    expect(first.bars).toHaveLength(2);
    expect(mock.invoke).toHaveBeenCalledTimes(1);
    expect(mock.invoke).toHaveBeenLastCalledWith('get_intraday_history_raw', { input });
    expect(Object.keys((mock.invoke.mock.calls[0]?.[1] as { input: object }).input)).toEqual([
      'version', 'symbol', 'exchange', 'timeFrame', 'fromUs', 'toUs', 'limit',
    ]);

    const withMore = { ...input, before: first.historyPage.nextBefore ?? undefined, databasePath: 'A' };
    await desktop.getIntradayHistory(withMore as IntradayHistoryInput);
    expect(mock.invoke).toHaveBeenLastCalledWith('get_intraday_history_raw', {
      input: { ...input, before: '1:3t:0a1b2c3d:1790812800000000:7' },
    });
  });

  it('IEOD-01 I6: asks for the coverage of one symbol with the fields of the contract only', async () => {
    const coverage = {
      version: 1, symbol: 'ABC', exchange: 'XCH', finestTimeFrame: '1m', hasTicks: false, hasMinuteBars: true,
    };
    mock.invoke.mockResolvedValue(coverage);
    const desktop = await api();
    const request = { version: 1 as const, symbol: 'ABC', exchange: 'XCH', databasePath: 'A' };
    await expect(desktop.getIntradayCoverage(request)).resolves.toEqual(coverage);
    expect(mock.invoke).toHaveBeenCalledTimes(1);
    expect(mock.invoke).toHaveBeenLastCalledWith('get_intraday_coverage', {
      input: { version: 1, symbol: 'ABC', exchange: 'XCH' },
    });
  });

  it('asks again for every call: a page is never answered from a cache', async () => {
    mock.invoke.mockResolvedValue(page().buffer);
    const desktop = await api();
    await desktop.getIntradayHistory(input);
    await desktop.getIntradayHistory(input);
    expect(mock.invoke).toHaveBeenCalledTimes(2);
  });

  it('refuses times that are no whole microseconds before asking the backend', async () => {
    const desktop = await api();
    for (const change of [{ fromUs: 0.5 }, { toUs: Number.NaN }, { toUs: 2 ** 53 }]) {
      await expect(desktop.getIntradayHistory({ ...input, ...change })).rejects.toThrow(/whole microseconds/);
    }
    expect(mock.invoke).not.toHaveBeenCalled();
  });

  it('passes on a refusal from the backend and a damaged response', async () => {
    const desktop = await api();
    mock.invoke.mockRejectedValueOnce('Range bars cannot be read yet.');
    await expect(desktop.getIntradayHistory({ ...input, timeFrame: '10r' })).rejects.toBe('Range bars cannot be read yet.');
    mock.invoke.mockResolvedValueOnce(new ArrayBuffer(8));
    await expect(desktop.getIntradayHistory(input)).rejects.toThrow(/header/);
  });
});
