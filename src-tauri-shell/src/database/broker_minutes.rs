// The 1-minute bars that a broker gives of the past go into the bar store.
//
// Plan: docs/plans/2026-12-28_IST_BROKER_BACKFILL_PLAN.md, rules 5 to 7.
//
// They are stored as imported bars, by the same functions as a CSV import: a
// month file is always whole. What is there stays: an imported bar, and a bar
// built from ticks, unless the live feed saw only a part of its minute
// (`intraday_partial_minutes.rs`). Storing the same bars again changes nothing.
// No market is named here.

use std::path::Path;

use eod_broker_host::{AskedPeriod, TradingHours};
use eod_plugin_sdk::broker::{price_from_text, BrokerBarV1};
use rusqlite::Connection;

use super::broker_daily::{note_asked, BrokerBars, DaysOwner};
use super::intraday_bar_refresh::{
    with_refresh_lock, BarRefreshReport, IncomingBars, SameTimePolicy,
};
use super::intraday_bar_store::{bar_month_start_us, find_other_size_scale};
use super::intraday_daily_build::{DailyBarClock, DailyRecord};
use super::intraday_format::{
    civil_from_days, BarRecord, BAR_FLAG_IMPORTED, MICROS_PER_DAY, MICROS_PER_MINUTE,
};
use super::intraday_tick_csv::TICK_CSV_PRICE_SCALE;
use super::live_tick_join::fill_gaps;

/// A broker counts whole units, live and in the past.
pub(super) const SIZE_SCALE: u32 = 1;

fn prices(bar: &BrokerBarV1) -> Option<[i64; 4]> {
    let [open, high, low, close] =
        [&bar.open, &bar.high, &bar.low, &bar.close].map(|text| price_from_text(text));
    Some([open?, high?, low?, close?])
}

/// The 1-minute bars as they are stored: only those within the trading hours,
/// when the exchange has any. Without `keeps_volume`, theirs counts something
/// else than the live one and is left out.
pub fn minutes_to_store(
    bars: &[BrokerBarV1],
    hours: Option<&TradingHours>,
    keeps_volume: bool,
) -> Vec<BarRecord> {
    bars_to_store(bars, MICROS_PER_MINUTE, hours, keeps_volume)
}

/// The same for bars of this length.
pub(super) fn bars_to_store(
    bars: &[BrokerBarV1],
    length_us: i64,
    hours: Option<&TradingHours>,
    keeps_volume: bool,
) -> Vec<BarRecord> {
    bars.iter()
        .filter(|bar| bar.time_us % length_us == 0)
        .filter(|bar| hours.is_none_or(|hours| hours.count_in_the_past(bar.time_us)))
        .filter_map(|bar| {
            let [open, high, low, close] = prices(bar)?;
            Some(BarRecord {
                start_us: bar.time_us,
                open,
                high,
                low,
                close,
                volume: bar.volume.filter(|_| keeps_volume).unwrap_or(0),
                open_interest: 0,
                trade_count: 0,
                flags: BAR_FLAG_IMPORTED,
            })
        })
        .collect()
}

/// The date of a time on a clock, as `YYYYMMDD`.
fn date_of(time_us: i64, utc_offset_minutes: i16) -> Option<u32> {
    let local = time_us + i64::from(utc_offset_minutes) * MICROS_PER_MINUTE;
    let (year, month, day) = civil_from_days(local.div_euclid(MICROS_PER_DAY));
    u32::try_from(year * 10_000 + month * 100 + day).ok()
}

/// The daily bars as they are stored, each date once.
pub fn days_to_store(
    bars: &[BrokerBarV1],
    utc_offset_minutes: i16,
    keeps_volume: bool,
) -> Vec<DailyRecord> {
    let mut days: Vec<DailyRecord> = Vec::with_capacity(bars.len());
    for bar in bars {
        let (Some([open, high, low, close]), Some(date)) =
            (prices(bar), date_of(bar.time_us, utc_offset_minutes))
        else {
            continue;
        };
        if days.last().is_some_and(|last| last.date >= date) {
            continue;
        }
        days.push(DailyRecord {
            date,
            open,
            high,
            low,
            close,
            prev_close: days.last().map_or(0, |last| last.close),
            volume: bar.volume.filter(|_| keeps_volume).unwrap_or(0),
            open_interest: 0,
        });
    }
    days
}

/// Stores the 1-minute bars of `loaded`, which are in the order of time, and
/// notes `asked`, all that the broker was asked for until now. The built daily
/// file follows. True when a bar file was changed.
///
/// The caller must not hold the price-store operation lock.
pub fn store_broker_minutes(
    database_folder: &Path,
    connection: &Connection,
    owner: &DaysOwner,
    (exchange, symbol): (&str, &str),
    bars: &[BarRecord],
    (loaded, asked): (AskedPeriod, AskedPeriod),
    clock: &DailyBarClock,
) -> Result<bool, String> {
    with_refresh_lock(database_folder, connection, |store| {
        if find_other_size_scale(connection, exchange, symbol, SIZE_SCALE)?.is_some() {
            return Err(format!(
                "{exchange}:{symbol} is stored with decimals in its volume, and a broker has none. Its past prices were not loaded."
            ));
        }
        let mut report = BarRefreshReport::default();
        let mut rest = bars;
        while let Some(first) = rest.first() {
            let month_start_us = bar_month_start_us(first.start_us)?;
            let length = rest
                .iter()
                .position(|bar| bar_month_start_us(bar.start_us).ok() != Some(month_start_us))
                .unwrap_or(rest.len());
            let incoming = IncomingBars {
                bars: &rest[..length],
                size_scale: SIZE_SCALE,
                price_scale: TICK_CSV_PRICE_SCALE,
                policy: SameTimePolicy::Skip,
            };
            let prepared = store.prepare(exchange, symbol, month_start_us, Some(&incoming))?;
            store.publish(&prepared)?;
            store.record(connection, &prepared)?;
            report.add_partition(&prepared);
            rest = &rest[length..];
        }
        if report.bar_files_written > 0 {
            store.refresh_daily(exchange, symbol, clock, &mut report)?;
        }
        note_asked(
            connection,
            owner,
            exchange,
            symbol,
            BrokerBars::Minutes,
            asked,
        )?;
        fill_gaps(connection, exchange, symbol, loaded.from_us, loaded.to_us)?;
        Ok(report.bar_files_written > 0)
    })
}

#[cfg(test)]
#[path = "broker_minutes_tests.rs"]
mod tests;
