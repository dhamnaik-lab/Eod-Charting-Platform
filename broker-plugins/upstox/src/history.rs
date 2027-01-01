//! 1-minute and daily bars of the past. An answer has a list of candles: time,
//! open, high, low, close, volume and open interest, the newest first or last.
//!
//! The time of a bar is its start. Finished days come from one address and
//! today from another. Upstox names how far back it goes and how much one
//! answer has, so a longer period is asked for in parts.

use std::collections::BTreeMap;
use std::time::Instant;

use eod_broker_kit::broker::{BrokerBarSizeV1, BrokerBarV1};
use eod_broker_kit::price_text;
use serde::Deserialize;
use serde_json::Value;

use crate::time::{now, read_time, Day, SECOND_US};
use crate::web::{in_address, Problem, Web};

/// Of the prices of shares and indices.
const DECIMALS: usize = 2;
/// The first days that Upstox has: January 2022 and January 2000.
const FIRST_MINUTES: (i64, i64, i64) = (2022, 1, 1);
const FIRST_DAYS: (i64, i64, i64) = (2000, 1, 1);

/// How many days back the daily bars go today.
pub fn daily_days() -> u32 {
    let (year, month, day) = FIRST_DAYS;
    let back = now() - Day::new(year, month, day).start();
    u32::try_from(back / crate::time::DAY_S).unwrap_or(0)
}

/// What is asked for. `code` is Upstox's name of the symbol.
pub struct Wanted<'a> {
    pub code: &'a str,
    pub is_index: bool,
    pub size: BrokerBarSizeV1,
}

/// The bars from `from_us` on and before `to_us`.
pub fn load(
    web: &mut Web,
    address: &str,
    token: &str,
    wanted: &Wanted,
    (from_us, to_us): (i64, i64),
    until: Instant,
) -> Result<Vec<BrokerBarV1>, Problem> {
    let (unit, first, months) = match wanted.size {
        BrokerBarSizeV1::Minute => ("minutes", FIRST_MINUTES, 1),
        BrokerBarSizeV1::Day => ("days", FIRST_DAYS, 120),
        BrokerBarSizeV1::Second => {
            return Err("Upstox has no bars of a second.".into());
        }
    };
    let code = in_address(wanted.code);
    let today = Day::of(now());
    let first = Day::of(from_us.div_euclid(SECOND_US)).max(Day::new(first.0, first.1, first.2));
    let last = Day::of((to_us - 1).div_euclid(SECOND_US));
    let mut bars = BTreeMap::new();
    if last >= today {
        let answer = web.ask(&format!("{address}intraday/{code}/{unit}/1"), token, until)?;
        read(&answer.body, wanted, &mut bars)?;
    }
    let mut end = last.min(today.before());
    while end >= first {
        let start = end.first_of_months(months).max(first);
        let part = format!("{address}{code}/{unit}/1/{}/{}", end.text(), start.text());
        let answer = web.ask(&part, token, until)?;
        let found = read(&answer.body, wanted, &mut bars)?;
        // Before a share was listed, there is nothing in ten years.
        if !found && wanted.size == BrokerBarSizeV1::Day && start > first {
            break;
        }
        end = start.before();
    }
    let within = |bar: &BrokerBarV1| (from_us..to_us).contains(&bar.time_us);
    Ok(bars.into_values().filter(within).collect())
}

/// Whether there was any bar.
fn read(
    body: &[u8],
    wanted: &Wanted,
    bars: &mut BTreeMap<i64, BrokerBarV1>,
) -> Result<bool, Problem> {
    #[derive(Deserialize)]
    struct Said {
        data: Data,
    }
    #[derive(Deserialize)]
    struct Data {
        candles: Vec<Vec<Value>>,
    }
    let other = "Upstox's history has another form than expected.";
    let said: Said = serde_json::from_slice(body).map_err(|_| Problem::from(other))?;
    let candles = said.data.candles;
    let mut found = false;
    for bar in candles.iter().filter_map(|one| read_bar(one, wanted)) {
        bars.insert(bar.time_us, bar);
        found = true;
    }
    if !candles.is_empty() && !found {
        return Err(other.into());
    }
    Ok(found)
}

/// `None` for a line that is no possible bar. The app would refuse all bars
/// because of it.
fn read_bar(candle: &[Value], wanted: &Wanted) -> Option<BrokerBarV1> {
    let [time, open, high, low, close, volume, ..] = candle else {
        return None;
    };
    let value = |one: &Value| paise(one.as_f64()?);
    let (first, last) = (value(open)?, value(close)?);
    let (low, high) = (value(low)?, value(high)?);
    if low > first.min(last) || high < first.max(last) {
        return None;
    }
    let text = |price| price_text(price, DECIMALS);
    let start = read_time(time.as_str()?)?;
    let is_day = wanted.size == BrokerBarSizeV1::Day;
    let start = if is_day {
        Day::of(start).start()
    } else {
        start
    };
    // It may be written with a decimal point.
    let units = volume.as_u64().or_else(|| {
        let volume = volume.as_f64().filter(|volume| *volume >= 0.0)?;
        Some(volume as u64)
    });
    Some(BrokerBarV1 {
        time_us: start * SECOND_US,
        open: text(first),
        high: text(high),
        low: text(low),
        close: text(last),
        volume: units.filter(|_| !wanted.is_index),
    })
}

/// A price as Upstox sends it, in whole paise. 1234.05 cannot be written
/// exactly as an `f64`, so the nearest paisa is the one that was meant.
fn paise(price: f64) -> Option<u64> {
    let paise = (price * 100.0).round();
    (1.0..1e15).contains(&paise).then_some(paise as u64)
}

/// The same as a text, such as `1234.05`. `None` when it is no price.
pub fn shown_price(price: f64) -> Option<String> {
    paise(price).map(|paise| price_text(paise, DECIMALS))
}

#[cfg(test)]
mod tests {
    use super::{read, shown_price, Wanted};
    use eod_broker_kit::broker::BrokerBarSizeV1::{self, Day, Minute};
    use std::collections::BTreeMap;

    fn wanted(size: BrokerBarSizeV1, is_index: bool) -> Wanted<'static> {
        Wanted {
            code: "NSE_EQ|INE002A01018",
            is_index,
            size,
        }
    }

    #[test]
    fn a_price_keeps_every_paisa() {
        for (price, text) in [
            (1234.05, "1234.05"),
            (0.05, "0.05"),
            (1300.0, "1300.00"),
            (26001.149999999998, "26001.15"),
        ] {
            assert_eq!(shown_price(price).as_deref(), Some(text));
        }
        for wrong in [0.0, -1.0, f64::NAN, f64::INFINITY, 1e300] {
            assert_eq!(shown_price(wrong), None, "{wrong}");
        }
        for paise in (1..20_000_000_u64).step_by(7) {
            let text = eod_broker_kit::price_text(paise, 2);
            assert_eq!(shown_price(text.parse().unwrap()), Some(text));
        }
    }

    #[test]
    fn candles_become_bars_in_order() {
        let body = r#"{"status":"success","data":{"candles":[
            ["2026-12-24T09:16:00+05:30",1235.15,1236,1235,1235.5,10,0],
            ["2026-12-24T09:15:00+05:30",1234.05,1236,1233.5,1235.15,559982,0],
            ["2026-12-24T09:17:00+05:30",10.5,10.6,10.25,10.75,1,0],
            ["wrong",1,1,1,1,1,0],
            [1]]}}"#;
        let mut bars = BTreeMap::new();
        assert!(read(body.as_bytes(), &wanted(Minute, false), &mut bars).unwrap());
        let bars: Vec<_> = bars.into_values().collect();
        assert_eq!(bars.len(), 2);
        assert_eq!(bars[0].time_us, 1_798_083_900_000_000);
        let prices = [&bars[0].open, &bars[0].high, &bars[0].low, &bars[0].close];
        assert_eq!(prices, ["1234.05", "1236.00", "1233.50", "1235.15"]);
        assert_eq!(bars[0].volume, Some(559_982));
        // An index has none, whatever is written there.
        let mut bars = BTreeMap::new();
        read(body.as_bytes(), &wanted(Minute, true), &mut bars).unwrap();
        assert!(bars.values().all(|bar| bar.volume.is_none()));
    }

    #[test]
    fn a_day_starts_at_midnight_in_india() {
        for time in ["00:00:00", "09:15:00"] {
            let body = format!(
                r#"{{"data":{{"candles":[["2026-12-24T{time}+05:30",10,11,9,10.5,9.0E5,0]]}}}}"#
            );
            let mut bars = BTreeMap::new();
            read(body.as_bytes(), &wanted(Day, false), &mut bars).unwrap();
            let bar = &bars[&1_798_050_600_000_000];
            assert_eq!(bar.volume, Some(900_000));
        }
    }

    #[test]
    fn an_answer_of_another_form_is_said() {
        let mut bars = BTreeMap::new();
        let mut hear = |body: &str| read(body.as_bytes(), &wanted(Minute, false), &mut bars);
        assert!(!hear(r#"{"status":"success","data":{"candles":[]}}"#).unwrap());
        for wrong in [
            "",
            "<html>",
            r#"{"status":"success"}"#,
            r#"{"data":{"candles":[["24-12-2026",1,1,1,1,1,0]]}}"#,
        ] {
            assert!(hear(wrong).is_err(), "{wrong}");
        }
    }
}
