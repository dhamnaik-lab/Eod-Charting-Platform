// Range bars and the price step they need (IEOD-01, phase I8).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, section 6.2.
//
// The rule, fixed by the tests at the end of this file before anything read
// range bars:
//
// - The range of a time frame is its count times the symbol's price step.
// - A trade joins the open bar. The bar is complete as soon as its high minus
//   its low reaches the range, and the next trade opens the next bar.
// - A trade that jumps more than one range completes the bar it joins. That
//   bar is then taller than the range. No bar is made for prices that never
//   traded, and no price is made up: open, high, low and close are always the
//   prices of real trades.
// - Bars are counted from the first trade a chart shows of each trading day,
//   as tick bars are, so the same bars appear wherever a chart starts
//   loading. The last bar of a trading day can be shorter than the range.
// - A trade the spike filter leaves out counts in the volume and the trade
//   count of the bar it falls in, never in its prices or its range.
//
// The price step is stored per symbol as exact decimal text in the settings
// table. Nothing here names a market: an exchange name is only a label.

use std::collections::BTreeMap;
use std::path::Path;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use super::intraday_format::INTRADAY_DEFAULT_PRICE_SCALE;
use super::intraday_history::tick_file_days;
use super::intraday_store::{read_tick_partition, tick_partition_path};
use super::intraday_tick_csv::{normalize_name, parse_decimal, validate_exchange, validate_symbol};
use super::settings::{read_setting_value, write_setting_value};

/// The version of the price step commands.
pub const INTRADAY_PRICE_STEP_VERSION: u32 = 1;
/// Settings key of one symbol's price step: this prefix, the exchange name,
/// `/`, the symbol. A name can never hold `/`.
pub const INTRADAY_PRICE_STEP_KEY_PREFIX: &str = "intraday.priceStep.v1.";
/// A price step keeps as many decimals as a stored price.
const PRICE_STEP_DECIMALS: u32 = 8;
const PRICE_STEP_SCALE: u64 = INTRADAY_DEFAULT_PRICE_SCALE as u64;

/// Reads a price step such as `0.5` as a whole number of 0.00000001 units.
/// Zero, a negative number and more than eight decimals are refused, so
/// nothing is ever rounded.
pub fn parse_price_step(text: &str) -> Result<u64, String> {
    let (negative, units) = parse_decimal("price step", text.trim(), PRICE_STEP_DECIMALS)?;
    if negative || units == 0 {
        return Err(format!(
            "The price step {:?} must be above zero.",
            text.trim()
        ));
    }
    Ok(units)
}

/// The shortest decimal text of a price step: `0.5`, `1`, `0.05`.
pub fn format_price_step(units: u64) -> String {
    let (whole, fraction) = (units / PRICE_STEP_SCALE, units % PRICE_STEP_SCALE);
    if fraction == 0 {
        return whole.to_string();
    }
    let digits = format!("{fraction:08}");
    format!("{whole}.{}", digits.trim_end_matches('0'))
}

/// The range of a range time frame in stored price units: `count` price
/// steps, for prices stored with `price_scale`.
pub fn range_in_price_units(count: u32, step_units: u64, price_scale: u32) -> Result<i64, String> {
    let scaled = u128::from(step_units) * u128::from(price_scale);
    if scaled % u128::from(PRICE_STEP_SCALE) != 0 {
        return Err(format!(
            "The price step {} is finer than the stored prices.",
            format_price_step(step_units)
        ));
    }
    let range = scaled / u128::from(PRICE_STEP_SCALE) * u128::from(count);
    match i64::try_from(range) {
        Ok(range) if range > 0 => Ok(range),
        _ => Err(format!(
            "{count} ranges of {} are too large to read.",
            format_price_step(step_units)
        )),
    }
}

/// Where the range bars of one trading day start: for every bar, the index of
/// its first trade. `prices` holds the trades of the day in order, with
/// `None` for a trade the spike filter leaves out. `range` is at least 1.
pub fn range_bar_starts<I>(prices: I, range: i64) -> Vec<usize>
where
    I: IntoIterator<Item = Option<i64>>,
{
    let mut cutter = RangeBarCutter::new(range);
    prices
        .into_iter()
        .enumerate()
        .filter_map(|(index, price)| cutter.takes(price).then_some(index))
        .collect()
}

/// The range bar rule for trades that arrive one after another: the trades
/// of one trading day in order, with `None` for a trade the spike filter
/// leaves out. `range` is at least 1.
#[derive(Debug, Clone)]
pub struct RangeBarCutter {
    range: i64,
    /// `None`: the next trade opens a bar. Inside: the high and the low of
    /// the open bar, once a trade with a price has joined it.
    open: Option<Option<(i64, i64)>>,
}

impl RangeBarCutter {
    pub fn new(range: i64) -> Self {
        Self { range, open: None }
    }

    /// Takes the next trade. `true` means that it is the first trade of a bar.
    pub fn takes(&mut self, price: Option<i64>) -> bool {
        let (starts_a_bar, extremes) = match self.open {
            Some(extremes) => (false, extremes),
            None => (true, None),
        };
        let extremes = match (extremes, price) {
            (extremes, None) => extremes,
            (None, Some(price)) => Some((price, price)),
            (Some((high, low)), Some(price)) => Some((high.max(price), low.min(price))),
        };
        self.open = match extremes {
            Some((high, low)) if high.saturating_sub(low) >= self.range => None,
            extremes => Some(extremes),
        };
        starts_a_bar
    }
}

/// The most common price change between two trades next to each other, in
/// the units of the prices. Trades at an unchanged price are not counted.
/// When two changes are equally common, the smaller one is taken.
pub fn most_common_price_change<I>(prices: I) -> Option<u64>
where
    I: IntoIterator<Item = i64>,
{
    let mut counts: BTreeMap<u64, u64> = BTreeMap::new();
    let mut last: Option<i64> = None;
    for price in prices {
        if let Some(last) = last {
            let change = price.abs_diff(last);
            if change != 0 {
                *counts.entry(change).or_insert(0) += 1;
            }
        }
        last = Some(price);
    }
    let mut best: Option<(u64, u64)> = None;
    for (change, count) in counts {
        // In rising order of change, so a tie keeps the smaller change.
        if best.is_none_or(|(_, most)| count > most) {
            best = Some((change, count));
        }
    }
    best.map(|(change, _)| change)
}

fn price_step_key(exchange: &str, symbol: &str) -> String {
    format!("{INTRADAY_PRICE_STEP_KEY_PREFIX}{exchange}/{symbol}")
}

/// The stored price step of a symbol, in 0.00000001 units. `exchange` and
/// `symbol` are given as stored, in capitals.
pub fn read_price_step(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> Result<Option<u64>, String> {
    match read_setting_value(connection, &price_step_key(exchange, symbol))? {
        Some(text) => parse_price_step(&text).map(Some).map_err(|error| {
            format!("The stored price step of {symbol} on {exchange} cannot be read. {error}")
        }),
        None => Ok(None),
    }
}

/// Stores a symbol's price step, or removes it with `None`. No tick file and
/// no bar file changes: range bars are built when a chart reads them.
pub fn write_price_step(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    step_units: Option<u64>,
) -> Result<(), String> {
    let key = price_step_key(exchange, symbol);
    match step_units {
        Some(units) => write_setting_value(connection, &key, &format_price_step(units)),
        None => connection
            .execute("DELETE FROM settings WHERE key = ?", params![key])
            .map(|_| ())
            .map_err(|error| error.to_string()),
    }
}

/// The price step the newest stored day of trades suggests: its most common
/// price change. `None` when the symbol has no trades or every trade of that
/// day has the same price.
pub fn suggested_price_step(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
) -> Result<Option<u64>, String> {
    let Some(day_number) = tick_file_days(database_folder, exchange, symbol)?
        .into_iter()
        .next_back()
    else {
        return Ok(None);
    };
    let path = tick_partition_path(database_folder, exchange, symbol, day_number)?;
    let Some((header, records)) = read_tick_partition(&path)? else {
        return Ok(None);
    };
    let Some(change) = most_common_price_change(records.iter().map(|record| record.price)) else {
        return Ok(None);
    };
    // The change is in the file's price units; a step is in 0.00000001 units.
    let scaled = u128::from(change) * u128::from(PRICE_STEP_SCALE);
    let scale = u128::from(header.spec.price_scale);
    if scaled % scale != 0 {
        return Ok(None);
    }
    Ok(u64::try_from(scaled / scale).ok())
}

/// Whose price step the dialog asks for.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntradayPriceStepInput {
    pub version: u32,
    pub exchange: String,
    pub symbol: String,
}

/// What the dialog stores. `price_step` left out removes the stored step.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveIntradayPriceStepInput {
    pub version: u32,
    pub exchange: String,
    pub symbol: String,
    pub price_step: Option<String>,
}

/// A symbol's price step as the dialog shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayPriceStepResult {
    pub version: u32,
    pub exchange: String,
    pub symbol: String,
    /// The stored step as decimal text. `None` when none is stored yet.
    pub price_step: Option<String>,
    /// The most common price change of the newest stored day of trades.
    /// Worked out only while no step is stored, so a symbol that has its
    /// step never reads a tick file for this.
    pub suggested_price_step: Option<String>,
    /// Whether the symbol has stored trades. Range bars are built from them.
    pub has_ticks: bool,
}

fn checked_names(version: u32, exchange: &str, symbol: &str) -> Result<(String, String), String> {
    if version != INTRADAY_PRICE_STEP_VERSION {
        return Err("Unsupported price step version.".to_string());
    }
    let (exchange, symbol) = (normalize_name(exchange), normalize_name(symbol));
    validate_exchange(&exchange)?;
    validate_symbol(&symbol)?;
    Ok((exchange, symbol))
}

/// Reads a symbol's price step and the suggestion for it. Nothing is written.
pub fn get_intraday_price_step(
    database_folder: &Path,
    connection: &Connection,
    input: &IntradayPriceStepInput,
) -> Result<IntradayPriceStepResult, String> {
    let (exchange, symbol) = checked_names(input.version, &input.exchange, &input.symbol)?;
    let price_step = read_price_step(connection, &exchange, &symbol)?.map(format_price_step);
    let has_ticks = !tick_file_days(database_folder, &exchange, &symbol)?.is_empty();
    let suggested_price_step = match price_step {
        Some(_) => None,
        None => suggested_price_step(database_folder, &exchange, &symbol)?.map(format_price_step),
    };
    Ok(IntradayPriceStepResult {
        version: INTRADAY_PRICE_STEP_VERSION,
        exchange,
        symbol,
        price_step,
        suggested_price_step,
        has_ticks,
    })
}

/// Stores or removes a symbol's price step and returns what is stored now.
pub fn save_intraday_price_step(
    database_folder: &Path,
    connection: &Connection,
    input: &SaveIntradayPriceStepInput,
) -> Result<IntradayPriceStepResult, String> {
    let (exchange, symbol) = checked_names(input.version, &input.exchange, &input.symbol)?;
    let step_units = input
        .price_step
        .as_deref()
        .map(parse_price_step)
        .transpose()?;
    if let Some(units) = step_units {
        // The largest range a time frame can ask for must be readable.
        range_in_price_units(10_000, units, INTRADAY_DEFAULT_PRICE_SCALE)?;
    }
    write_price_step(connection, &exchange, &symbol, step_units)?;
    get_intraday_price_step(
        database_folder,
        connection,
        &IntradayPriceStepInput {
            version: INTRADAY_PRICE_STEP_VERSION,
            exchange,
            symbol,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The bars of a day as `(first trade, last trade)` index pairs.
    fn bars(prices: &[i64], range: i64) -> Vec<(usize, usize)> {
        bars_with_gaps(
            &prices.iter().map(|&price| Some(price)).collect::<Vec<_>>(),
            range,
        )
    }

    fn bars_with_gaps(prices: &[Option<i64>], range: i64) -> Vec<(usize, usize)> {
        let starts = range_bar_starts(prices.iter().copied(), range);
        starts
            .iter()
            .enumerate()
            .map(|(bar, &start)| {
                let end = starts.get(bar + 1).copied().unwrap_or(prices.len());
                (start, end - 1)
            })
            .collect()
    }

    // The hand-checked day of the phase: a range of 10.
    //
    //  index  price   bar  high-low after the trade
    //    0     100     A    0
    //    1     104     A    4
    //    2      97     A    7
    //    3     107     A   10  -> complete: the range is reached exactly
    //    4     107     B    0
    //    5     109     B    2
    //    6     150     B   43  -> complete: one trade jumps four ranges
    //    7     151     C    0
    //    8     120     C   31  -> complete: a jump down of three ranges
    //    9     119     D    0
    //   10     125     D    6
    //   11     115     D   10  -> complete
    //   12     116     E    0
    //   13     118     E    2  -> the day ends; E is shorter than the range
    const DAY: [i64; 14] = [
        100, 104, 97, 107, 107, 109, 150, 151, 120, 119, 125, 115, 116, 118,
    ];

    #[test]
    fn range_bars_follow_the_hand_checked_day() {
        assert_eq!(
            bars(&DAY, 10),
            vec![(0, 3), (4, 6), (7, 8), (9, 11), (12, 13)]
        );
    }

    #[test]
    fn a_trade_that_jumps_several_ranges_completes_one_bar_and_makes_no_other() {
        // 100 then 150 with a range of 10: one bar from 100 to 150, five
        // ranges tall. No bars are made for 110, 120, 130 and 140.
        assert_eq!(bars(&[100, 150], 10), vec![(0, 1)]);
        // The trade after the jump opens the next bar at its own price.
        assert_eq!(bars(&[100, 150, 150, 151], 10), vec![(0, 1), (2, 3)]);
        // A jump right after a complete bar opens a bar alone and waits.
        assert_eq!(bars(&[100, 110, 200, 201, 190], 10), vec![(0, 1), (2, 4)]);
    }

    #[test]
    fn a_bar_is_complete_when_the_range_is_reached_not_passed() {
        // 9 is not enough, 10 is.
        assert_eq!(bars(&[100, 109, 100, 109], 10), vec![(0, 3)]);
        assert_eq!(bars(&[100, 110, 100, 110], 10), vec![(0, 1), (2, 3)]);
        // High and low count, not open and close.
        assert_eq!(bars(&[100, 95, 105, 100], 10), vec![(0, 2), (3, 3)]);
    }

    #[test]
    fn a_range_of_one_unit_closes_a_bar_at_every_price_change() {
        assert_eq!(
            bars(&[5, 5, 5, 6, 6, 7, 7, 7], 1),
            vec![(0, 3), (4, 5), (6, 7)]
        );
        // A day at one price is one bar that never completes.
        assert_eq!(bars(&[5, 5, 5, 5], 1), vec![(0, 3)]);
        assert_eq!(bars(&[], 1), vec![]);
    }

    #[test]
    fn a_left_out_trade_joins_a_bar_and_never_moves_its_range() {
        // The trade at 500 is left out: bar A still needs 110 to complete.
        assert_eq!(
            bars_with_gaps(&[Some(100), None, Some(105), Some(110), Some(111)], 10),
            vec![(0, 3), (4, 4)]
        );
        // Left out right after a complete bar: it opens the next bar, which
        // takes its prices from the trades that follow.
        assert_eq!(
            bars_with_gaps(&[Some(100), Some(110), None, Some(111), Some(121)], 10),
            vec![(0, 1), (2, 4)]
        );
        // Only left-out trades at the end: a bar without prices, which a
        // chart drops.
        assert_eq!(
            bars_with_gaps(&[Some(100), Some(110), None, None], 10),
            vec![(0, 1), (2, 3)]
        );
    }

    #[test]
    fn the_bars_do_not_depend_on_how_far_the_day_is_read() {
        // A day read up to any trade gives the same bars up to that trade.
        let whole = range_bar_starts(DAY.iter().map(|&price| Some(price)), 10);
        for length in 0..=DAY.len() {
            let part = range_bar_starts(DAY[..length].iter().map(|&price| Some(price)), 10);
            let expected: Vec<usize> = whole
                .iter()
                .copied()
                .filter(|&start| start < length)
                .collect();
            assert_eq!(part, expected, "length {length}");
        }
    }

    #[test]
    fn a_price_step_is_exact_decimal_text() {
        assert_eq!(parse_price_step("0.5"), Ok(50_000_000));
        assert_eq!(parse_price_step(" 1 "), Ok(100_000_000));
        assert_eq!(parse_price_step("0.05"), Ok(5_000_000));
        assert_eq!(parse_price_step("0.00000001"), Ok(1));
        assert_eq!(parse_price_step("25.000"), Ok(2_500_000_000));
        for wrong in ["0", "0.0", "-0.5", "", "abc", "1e-2", "0.000000001", "1,5"] {
            assert!(parse_price_step(wrong).is_err(), "{wrong:?}");
        }
        for (units, text) in [
            (50_000_000, "0.5"),
            (100_000_000, "1"),
            (5_000_000, "0.05"),
            (1, "0.00000001"),
            (2_500_000_000, "25"),
            (123_450_000, "1.2345"),
        ] {
            assert_eq!(format_price_step(units), text);
            assert_eq!(parse_price_step(text), Ok(units));
        }
    }

    #[test]
    fn a_range_is_the_count_times_the_step_in_stored_units() {
        // 100 ranges of 0.5 are 50, stored with eight decimals.
        assert_eq!(
            range_in_price_units(100, 50_000_000, 100_000_000),
            Ok(5_000_000_000)
        );
        // Prices stored with two decimals: 0.05 is 5 units.
        assert_eq!(range_in_price_units(3, 5_000_000, 100), Ok(15));
        // A step finer than the stored prices is refused, never rounded.
        assert!(range_in_price_units(1, 5_000_000, 10)
            .unwrap_err()
            .contains("finer than the stored prices"));
        assert!(range_in_price_units(10_000, u64::MAX, 100_000_000)
            .unwrap_err()
            .contains("too large"));
    }

    #[test]
    fn the_most_common_price_change_is_the_suggested_step() {
        // Changes: 5, 5, 10, 5, 0, 15 -> 5 is the most common.
        assert_eq!(
            most_common_price_change([100, 105, 100, 110, 105, 105, 120]),
            Some(5)
        );
        // A tie takes the smaller change.
        assert_eq!(most_common_price_change([100, 110, 105, 115, 110]), Some(5));
        assert_eq!(most_common_price_change([100, 100, 100]), None);
        assert_eq!(most_common_price_change([100]), None);
        assert_eq!(most_common_price_change([]), None);
    }
}
