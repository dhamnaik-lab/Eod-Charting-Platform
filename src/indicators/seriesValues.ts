/**
 * The values of one line of a chart, one for each bar.
 *
 * A list of `number | null` keeps each number as an object of its own. On a live chart that is a new
 * object for each bar at each new price, and clearing them away took longer than the formulas. A
 * `NumberRow` keeps the same values as plain numbers side by side.
 *
 * Indicators may give either. Read them with `valueAt`, which answers `null` for a bar without a
 * value in both. `values[index]` does not compile, because a gap in a row is `NaN` and not `null`.
 */
export class NumberRow {
  /** `NaN` where a bar has no value. */
  readonly numbers: Float64Array;

  constructor(numbers: Float64Array) {
    this.numbers = numbers;
  }

  /** A row without a value yet. */
  static empty(length: number): NumberRow {
    return new NumberRow(new Float64Array(length).fill(NaN));
  }

  get length(): number {
    return this.numbers.length;
  }
}

export type ValueList = Array<number | null>;
export type SeriesValues = ValueList | NumberRow;

/** The value of one bar, or `null` when it has none or lies outside the chart. */
export function valueAt(values: SeriesValues, index: number): number | null {
  const value = values instanceof NumberRow ? values.numbers[index] : values[index];
  if (value === undefined) return null;
  return values instanceof NumberRow && Number.isNaN(value) ? null : value;
}

/** The values as a list. A list is given back as it is, so do not change the answer. */
export function listOf(values: SeriesValues): ValueList {
  if (!(values instanceof NumberRow)) return values;
  const { numbers } = values;
  const list = new Array<number | null>(numbers.length).fill(null);
  for (let i = 0; i < numbers.length; i += 1) {
    if (!Number.isNaN(numbers[i])) list[i] = numbers[i];
  }
  return list;
}
