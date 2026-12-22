import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chartPatternScannerDefinitions, runChartPatternScanner } from '@/features/chartPatterns';
import { detectDevelopingChartPatterns } from '@/features/chartPatterns/developingPatterns';
import { latestCupHandleSetup, latestVcpSetup } from '@/features/chartPatterns/setups';
import type { EodBar, ScannerResult } from '@/features/scanner/types';

// SCN-3: scanner audit findings N-21 (one fixed base length) and N-22 (wrong handle drawn).
// The cases below are shared with Rust `native_scanner::parity::pattern_lengths`. After a wanted
// change of the rules, run this file once with UPDATE_PATTERN_LENGTH_FIXTURE=1.

const FIXTURE_PATH = resolve(process.cwd(), 'src/features/scanner/fixtures/chartPatternLengthParityFixtures.v1.json');
const START = Date.UTC(2023, 0, 1);
const PATTERN_IDS = [
  'chart_cup_handle', 'chart_inverted_cup_handle', 'chart_vcp_volatility_contraction', 'chart_base_on_base',
] as const;

type PatternId = (typeof PATTERN_IDS)[number];
type Row = [open: number, high: number, low: number, close: number, volume: number];
interface FixtureCase { id: string; series: string; end: number; patternId: PatternId; expected: ScannerResult | null }
interface Fixture { version: 1; startDate: string; series: Record<string, Row[]>; cases: FixtureCase[] }

const cents = (value: number) => Number(value.toFixed(2));
const around = (close: number, reach = 0.5, volume = 100_000): Row =>
  [cents(close - reach / 2), cents(close + reach), cents(close - reach), cents(close), volume];
const dip = (length: number, rim: number, depth: number): Row[] =>
  Array.from({ length }, (_, index) => around(rim - depth * Math.sin((Math.PI * index) / (length - 1))));
/** Prices far from the pattern, so that nothing before it can serve as a rim or a base. */
const before = (length: number, from: number, to: number): Row[] =>
  Array.from({ length }, (_, index) => around(from + ((to - from) * index) / (length - 1) + (index % 2 ? 0.4 : -0.4)));

function vcpRows(): Row[] {
  const rows = Array.from({ length: 15 }, (_, index) => around(70 + (30 * index) / 14, 0.6, 150_000));
  for (const [depth, volume] of [[19, 160_000], [8.5, 120_000], [3.5, 75_000]] as const) {
    for (let index = 0; index < 12; index += 1) {
      const [open, , low, close] = around(99.2 - depth * Math.sin((Math.PI * index) / 11), 0.4);
      rows.push([open, index === 0 || index === 11 ? 100 : cents(close + 0.4), low, close, volume]);
    }
  }
  return [...rows, [99.4, 104.5, 99.2, 103.8, 280_000]];
}

function baseOnBaseRows(): Row[] {
  const wave = (length: number, middle: number, reach: number): Row[] =>
    Array.from({ length }, (_, index) => around(middle + reach * Math.sin(index * 0.8), 0.8));
  const advance = Array.from({ length: 10 }, (_, index) => around(104 + ((index + 1) * 12) / 10, 0.7));
  return [...wave(30, 100, 3), ...advance, ...wave(14, 117, 2), [119.2, 124.5, 119, 123.6, 260_000]];
}

const mirror = (rows: Row[]): Row[] =>
  rows.map(([open, high, low, close, volume]) => [cents(200 - open), cents(200 - low), cents(200 - high), cents(200 - close), volume]);

const cupRows = (cup: number, handle: number): Row[] => [
  ...dip(cup, 100, 20), ...dip(handle, 99.4, 3), [99.5, 104.5, 99.2, 104, 260_000],
];

function randomRows(seed: number, length: number): Row[] {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  let price = 100;
  let spread = 0.018;
  let drift = 0;
  return Array.from({ length }, (_, index): Row => {
    if (index % 60 === 0) {
      spread = 0.008 + next() * 0.02;
      drift = (next() - 0.45) * 0.004;
    }
    const open = price * (1 + normal() * spread * 0.3);
    const close = price * Math.exp(drift + normal() * spread);
    const high = Math.max(open, close) * (1 + Math.abs(normal()) * spread * 0.4);
    const low = Math.min(open, close) * (1 - Math.abs(normal()) * spread * 0.4);
    price = close;
    return [cents(open), cents(high), cents(low), cents(close), Math.round(100_000 * (0.5 + next()))];
  });
}

function toBars(rows: readonly Row[], symbol = 'LENGTH'): EodBar[] {
  return rows.map(([open, high, low, close, volume], index) => ({
    symbol, date: new Date(START + index * 86_400_000).toISOString().slice(0, 10), open, high, low, close, volume,
  }));
}

function detect(patternId: PatternId, bars: EodBar[]): ScannerResult | null {
  const definition = chartPatternScannerDefinitions.find((item) => item.id === patternId)!;
  const result = runChartPatternScanner({ exchange: 'NSE', symbol: 'LENGTH', bars }, definition);
  return result ? { ...result, generatedAt: '2026-12-22T00:00:00.000Z' } : null;
}

function buildFixture(): Fixture {
  const longCup = [...before(180, 150, 128), ...cupRows(200, 18)];
  const series: Record<string, Row[]> = {
    vcp36: [...before(360, 78, 70), ...vcpRows()],
    cup60: [...before(330, 140, 118), ...cupRows(60, 4)],
    invertedCup60: mirror([...before(330, 140, 118), ...cupRows(60, 4)]),
    cup200: longCup,
    baseOnBase30: [...before(300, 70, 84), ...baseOnBaseRows()],
  };
  const cases: FixtureCase[] = [];
  const add = (seriesId: string, end: number, patternId: PatternId) => cases.push({
    id: `${seriesId}@${end}:${patternId}`, series: seriesId, end, patternId,
    expected: detect(patternId, toBars(series[seriesId]!.slice(0, end)).slice(-800)),
  });
  for (const [seriesId, patternId] of [
    ['vcp36', 'chart_vcp_volatility_contraction'], ['cup60', 'chart_cup_handle'],
    ['invertedCup60', 'chart_inverted_cup_handle'], ['cup200', 'chart_cup_handle'], ['baseOnBase30', 'chart_base_on_base'],
  ] as const) {
    add(seriesId, series[seriesId]!.length, patternId);
    add(seriesId, series[seriesId]!.length - 1, patternId);
  }
  // Random prices: some ends that match and some that do not, for each pattern.
  for (let seed = 1; seed <= 14; seed += 1) {
    const seriesId = `random${seed}`;
    const rows = randomRows(seed, 700);
    const bars = toBars(rows);
    const chosen: Array<[number, PatternId]> = [];
    for (const patternId of PATTERN_IDS) {
      const wanted = patternId === 'chart_vcp_volatility_contraction' ? 3 : 1;
      let matches = 0;
      for (let end = 60 + seed * 7; end <= rows.length && matches < wanted; end += 1) {
        if (detect(patternId, bars.slice(0, end))) {
          chosen.push([end, patternId], [end - 1, patternId]);
          matches += 1;
          end += 90;
        }
      }
    }
    if (chosen.length > 0) series[seriesId] = rows.slice(0, Math.max(...chosen.map(([end]) => end)));
    chosen.forEach(([end, patternId]) => add(seriesId, end, patternId));
  }
  return { version: 1, startDate: '2023-01-01', series, cases };
}

describe('N-21: a base is found at any length in the range, whatever the history', () => {
  it('matches the shared fixture, which Rust checks too', () => {
    const fixture = buildFixture();
    const text = `${JSON.stringify(fixture)}\n`;
    if (process.env.UPDATE_PATTERN_LENGTH_FIXTURE === '1') writeFileSync(FIXTURE_PATH, text, 'utf8');
    expect(readFileSync(FIXTURE_PATH, 'utf8').replace(/\r\n/g, '\n') === text, 'The shared pattern length cases changed.').toBe(true);
    const found = (patternId: PatternId) => fixture.cases.filter((item) => item.patternId === patternId && item.expected).length;
    PATTERN_IDS.forEach((patternId) => expect(found(patternId), patternId).toBeGreaterThanOrEqual(3));
    expect(fixture.cases.filter((item) => !item.expected).length).toBeGreaterThan(20);
  });

  it.each([63, 93, 213, 411])('finds the same 36-bar VCP with %i bars loaded', (loaded) => {
    const bars = toBars([...before(360, 78, 70), ...vcpRows()]);
    const setup = latestVcpSetup(bars.slice(-loaded))!;
    expect(setup).toEqual(latestVcpSetup(bars));
    expect(setup.pivotLevel).toBe(100.6);
    // 20.5%, 9.6% and 4.7% by hand from the three pullbacks above.
    expect(setup.stages.map((stage) => Math.round(stage.depthPct))).toEqual([20, 10, 5]);
  });

  it.each([65, 120, 200, 300, 395])('finds the same 60-bar cup and handle with %i bars loaded', (loaded) => {
    const bars = toBars([...before(330, 140, 118), ...cupRows(60, 4)]);
    const setup = latestCupHandleSetup(bars.slice(-loaded), 'bullish')!;
    expect(setup.handleBarCount).toBe(4);
    expect(setup.rimLevel).toBeGreaterThan(98);
    expect(setup.cupExtreme).toBeCloseTo(79.5, 1);
  });

  it('does not take a shallow dip, a one-sided drop or a new high for a cup', () => {
    const find = (rows: Row[]) => latestCupHandleSetup(toBars([...before(330, 140, 118), ...rows]), 'bullish');
    const handle = [...dip(4, 99.4, 0.6), [99.5, 104.5, 99.2, 104, 260_000] as Row];
    expect(find([...dip(60, 100, 6), ...handle])).toBeNull();
    expect(find([...Array.from({ length: 55 }, (_, index) => around(100 - 0.05 * index)), ...dip(6, 98, 18), ...handle])).toBeNull();
  });

  it('shows the same cup as a developing pattern before the breakout', () => {
    const bars = toBars([...before(330, 140, 118), ...dip(60, 100, 20), ...dip(4, 99.4, 3), around(98.6, 0.3)]);
    const definition = chartPatternScannerDefinitions.find((item) => item.id === 'chart_cup_handle')!;
    const context = { exchange: 'NSE', symbol: 'LENGTH', bars };
    expect(runChartPatternScanner(context, definition)).toBeNull();
    const [developing] = detectDevelopingChartPatterns({
      target: { exchange: 'NSE', symbol: 'LENGTH' }, bars, scannerIds: ['chart_cup_handle'],
    });
    expect(developing!.values!.cup_low).toBeCloseTo(79.5, 1);
  });
});

it('N-22: the drawing shows the handle and the right rim that were tested', () => {
  const bars = toBars([...before(180, 150, 128), ...cupRows(200, 18)]);
  const setup = latestCupHandleSetup(bars, 'bullish')!;
  expect(setup.handleBarCount).toBeGreaterThanOrEqual(10);
  const geometry = detect('chart_cup_handle', bars)!.chartPattern!.geometry!;
  const firstHandleBar = bars[bars.length - 1 - setup.handleBarCount]!;
  expect(geometry.zones![0]).toMatchObject({ startDate: firstHandleBar.date, endDate: bars.at(-2)!.date });
  expect(geometry.trendLines!.find((line) => line.id === 'cup-right')!.end.date).toBe(bars[bars.length - 2 - setup.handleBarCount]!.date);
});
