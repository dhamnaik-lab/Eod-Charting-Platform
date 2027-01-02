import { useSyncExternalStore } from 'react';
import { NumberRow } from '../seriesValues';
import wasmUrl from './eod_indicators.wasm?url';

/**
 * Trial: six indicator formulas in Rust, run inside the chart window as WebAssembly.
 *
 * The formulas are in `crates/eod-indicators`, their door in `crates/eod-indicators-wasm`. They are
 * off until `activateRustFormulas` is called; `rustIndicatorSwitch.ts` does that when the user asks.
 * While they are off, or when a call does not fit, `fastFormulas.ts` uses its own loops.
 */
type Row = NumberRow;
type Input = readonly number[] | Float64Array;

/** What a chart does to each value of a row, such as rounding it. Done while the row is read, not in a second pass. */
type Finish = (value: number) => number;

interface Door {
  memory: WebAssembly.Memory;
  door_version(): number;
  table(bars: number, rows: number): number;
  sma(bars: number, period: number): number;
  ema(bars: number, period: number): number;
  rsi(bars: number, period: number): number;
  macd(bars: number, fast: number, slow: number, signal: number): number;
  atr(bars: number, period: number): number;
  bollinger(bars: number, period: number, deviations: number): number;
}

/** Must be the `DOOR_VERSION` of the Rust side. */
const DOOR_VERSION = 1;

/** Larger periods do not fit the numbers of the Rust side. No chart has that many bars. */
const MOST_PERIOD = 0x7fff_ffff;

const fits = (...periods: number[]): boolean => periods.every((period) => period <= MOST_PERIOD);

/** The formulas of one loaded file. Each answers `null` when the call does not fit. */
export class RustFormulas {
  private readonly door: Door;

  constructor(door: Door) {
    this.door = door;
  }

  sma(values: Input, period: number): Row | null {
    return this.one([values], fits(period), (bars) => this.door.sma(bars, period));
  }

  ema(values: Input, period: number): Row | null {
    return this.one([values], fits(period), (bars) => this.door.ema(bars, period));
  }

  /** In full; `finish` rounds it. */
  rsi(values: Input, period: number, finish?: Finish): Row | null {
    return this.run([values], [finish], fits(period), (bars) => this.door.rsi(bars, period))?.[0] ?? null;
  }

  atr(highs: Input, lows: Input, closes: Input, period: number): Row | null {
    return this.one([highs, lows, closes], fits(period), (bars) => this.door.atr(bars, period));
  }

  /** The line, its signal and the histogram. */
  macd(
    values: Input,
    fast: number,
    slow: number,
    signal: number,
    finishSignal?: Finish,
  ): [Row, Row, Row] | null {
    return this.run([values], [undefined, finishSignal, undefined], fits(fast, slow, signal), (bars) =>
      this.door.macd(bars, fast, slow, signal)) as [Row, Row, Row] | null;
  }

  /** The middle, upper and lower band. */
  bollinger(values: Input, period: number, deviations: number): [Row, Row, Row] | null {
    return this.run([values], [undefined, undefined, undefined], fits(period), (bars) =>
      this.door.bollinger(bars, period, deviations)) as [Row, Row, Row] | null;
  }

  private one(inputs: Input[], allowed: boolean, formula: (bars: number) => number): Row | null {
    return this.run(inputs, [undefined], allowed, formula)?.[0] ?? null;
  }

  private run(
    inputs: Input[],
    /** One for each result row. */
    results: Array<Finish | undefined>,
    allowed: boolean,
    formula: (bars: number) => number,
  ): Row[] | null {
    const bars = inputs[0].length;
    if (!allowed || bars === 0 || inputs.some((input) => input.length !== bars)) return null;
    const rows = inputs.length + results.length;
    const place = this.door.table(bars, rows);
    if (place === 0) return null;
    // Made after `table`, because memory that grows gets a new buffer.
    const table = new Float64Array(this.door.memory.buffer, place, bars * rows);
    inputs.forEach((input, index) => table.set(input, index * bars));
    if (formula(bars) !== 1) return null;
    return results.map((finish, index) => readRow(table, (inputs.length + index) * bars, bars, finish));
  }
}

/** A copy, because the table is used again by the next call. Both sides mark a gap with `NaN`. */
function readRow(table: Float64Array, start: number, bars: number, finish?: Finish): Row {
  const numbers = table.slice(start, start + bars);
  if (finish) {
    for (let i = 0; i < bars; i += 1) {
      if (!Number.isNaN(numbers[i])) numbers[i] = finish(numbers[i]);
    }
  }
  return new NumberRow(numbers);
}

export async function createRustFormulas(bytes: BufferSource): Promise<RustFormulas> {
  const { instance } = await WebAssembly.instantiate(bytes);
  const door = instance.exports as unknown as Door;
  const version = typeof door.door_version === 'function' ? door.door_version() : 0;
  if (version !== DOOR_VERSION) {
    throw new Error(`The Rust indicator file has version ${version}, but the chart needs ${DOOR_VERSION}`);
  }
  return new RustFormulas(door);
}

let loading: Promise<RustFormulas> | null = null;

/** Loads the file once. A load that failed is tried again at the next call. */
export function loadRustFormulas(): Promise<RustFormulas> {
  loading ??= fetch(wasmUrl)
    .then((response) => {
      if (!response.ok) throw new Error(`The Rust indicator file could not be read (${response.status})`);
      return response.arrayBuffer();
    })
    .then(createRustFormulas)
    .catch((error: unknown) => {
      loading = null;
      throw error;
    });
  return loading;
}

let active: RustFormulas | null = null;
const listeners = new Set<() => void>();

/** The formulas that the charts use now, or `null` for the loops in TypeScript. */
export function activeRustFormulas(): RustFormulas | null {
  return active;
}

/** Turns the formulas on, or off with `null`. Charts are told, and calculate again. */
export function activateRustFormulas(formulas: RustFormulas | null): void {
  if (active === formulas) return;
  active = formulas;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRustFormulasActive(): boolean {
  return useSyncExternalStore(subscribe, () => active !== null, () => false);
}
