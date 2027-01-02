//! The door between a chart window and `eod-indicators`.
//!
//! The window asks for a table with `table`, writes its input rows into it, calls one formula and
//! reads the rows behind the input. All rows have the same number of bars. A formula answers 1, or
//! 0 when the table or a period does not fit; the window then uses its own formula.
//!
//! `src/indicators/rust/rustIndicators.ts` is the other side. After a change here or in the
//! formulas, run `npm run indicators:wasm` and commit the new file.

use std::cell::RefCell;

thread_local! {
    static TABLE: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

/// Grown when the exported functions or the order of the rows change. The window checks it.
const DOOR_VERSION: u32 = 1;

/// More than any chart needs; it keeps a wrong number from asking for all the memory there is.
const MOST_NUMBERS: usize = 64 * 1024 * 1024;

#[no_mangle]
pub extern "C" fn door_version() -> u32 {
    DOOR_VERSION
}

/// The place of a table of `bars` x `rows` numbers, or 0 when that is too much. What it holds is undefined.
#[no_mangle]
pub extern "C" fn table(bars: usize, rows: usize) -> *mut f64 {
    let Some(size) = bars.checked_mul(rows).filter(|size| *size <= MOST_NUMBERS) else {
        return std::ptr::null_mut();
    };
    TABLE.with_borrow_mut(|table| {
        if table.len() < size {
            table.resize(size, 0.0);
        }
        table.as_mut_ptr()
    })
}

/// Runs a formula on the input rows and the result rows of the table.
fn run(
    bars: usize,
    input_rows: usize,
    output_rows: usize,
    formula: impl FnOnce(&[f64], &mut [f64]) -> bool,
) -> u32 {
    TABLE.with_borrow_mut(|table| {
        let input = input_rows * bars;
        let Some(used) = table.get_mut(..input + output_rows * bars) else {
            return 0;
        };
        let (input, output) = used.split_at_mut(input);
        u32::from(formula(input, output))
    })
}

/// Input: values. Result: the average.
#[no_mangle]
pub extern "C" fn sma(bars: usize, period: usize) -> u32 {
    run(bars, 1, 1, |values, out| {
        eod_indicators::sma(values, period, out)
    })
}

/// Input: values. Result: the average.
#[no_mangle]
pub extern "C" fn ema(bars: usize, period: usize) -> u32 {
    run(bars, 1, 1, |values, out| {
        eod_indicators::ema(values, period, out)
    })
}

/// Input: values. Result: the index, not rounded.
#[no_mangle]
pub extern "C" fn rsi(bars: usize, period: usize) -> u32 {
    run(bars, 1, 1, |values, out| {
        eod_indicators::rsi(values, period, out)
    })
}

/// Input: values. Results: line, signal, histogram.
#[no_mangle]
pub extern "C" fn macd(bars: usize, fast: usize, slow: usize, signal: usize) -> u32 {
    run(bars, 1, 3, |values, out| {
        let (line, rest) = out.split_at_mut(bars);
        let (signal_row, histogram) = rest.split_at_mut(bars);
        eod_indicators::macd(values, (fast, slow, signal), line, signal_row, histogram)
    })
}

/// Input: highs, lows, closes. Result: the average range.
#[no_mangle]
pub extern "C" fn atr(bars: usize, period: usize) -> u32 {
    run(bars, 3, 1, |rows, out| {
        let (highs, rest) = rows.split_at(bars);
        let (lows, closes) = rest.split_at(bars);
        eod_indicators::atr(highs, lows, closes, period, out)
    })
}

/// Input: values. Results: middle, upper, lower.
#[no_mangle]
pub extern "C" fn bollinger(bars: usize, period: usize, deviations: f64) -> u32 {
    run(bars, 1, 3, |values, out| {
        let (middle, rest) = out.split_at_mut(bars);
        let (upper, lower) = rest.split_at_mut(bars);
        eod_indicators::bollinger(values, period, deviations, middle, upper, lower)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_formula_needs_a_table_of_its_size() {
        assert_eq!(sma(4, 2), 0);
        assert!(!table(4, 2).is_null());
        assert_eq!(sma(4, 2), 1);
        assert_eq!(macd(4, 1, 2, 1), 0);
        assert!(table(usize::MAX, 2).is_null());
        assert!(table(MOST_NUMBERS, 2).is_null());
    }
}
