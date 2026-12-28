//! Made-up prices. Each follows from the symbol and the time alone, so the
//! live prices and the 1-minute bars always agree. A daily bar looks at every
//! fifth minute only.

use eod_plugin_sdk::broker::{BrokerBarSizeV1, BrokerBarV1};

pub const SECOND_US: i64 = 1_000_000;
pub const MINUTE_US: i64 = 60 * SECOND_US;
pub const DAY_US: i64 = 24 * 60 * MINUTE_US;

/// The only exchange. Its name says that nothing here is real.
pub const EXCHANGE: &str = "SAMPLE";
/// `S0001` to `S2000`, and an index without a volume.
pub const SHARES: u32 = 2_000;
pub const INDEX: &str = "SAMPLEINDEX";

/// The number of a symbol: 0 for the index. Only the exact name is known.
pub fn number_of(exchange: &str, symbol: &str) -> Option<u32> {
    if exchange != EXCHANGE {
        return None;
    }
    if symbol == INDEX {
        return Some(0);
    }
    let digits = symbol.strip_prefix('S').filter(|rest| rest.len() == 4)?;
    if !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits
        .parse()
        .ok()
        .filter(|number| (1..=SHARES).contains(number))
}

/// The price in hundredths at a time.
fn price_at(number: u32, time_us: i64) -> i64 {
    let seconds = (time_us / SECOND_US) as f64;
    let own = f64::from(number) * 0.7;
    let middle = if number == 0 {
        2_500_000.0
    } else {
        5_000.0 + f64::from(number % 500) * 400.0
    };
    let wave = |hours: f64, size: f64| {
        size * (seconds * std::f64::consts::TAU / (hours * 3_600.0) + own).sin()
    };
    let moved = wave(190.0, 0.06) + wave(5.0, 0.012) + wave(0.31, 0.004) + wave(0.021, 0.0012);
    (middle * (1.0 + moved)).round() as i64
}

pub fn price_text(number: u32, time_us: i64) -> String {
    text(price_at(number, time_us))
}

fn text(hundredths: i64) -> String {
    format!("{}.{:02}", hundredths / 100, hundredths % 100)
}

fn volume_each_second(number: u32) -> u64 {
    u64::from(number % 50) + 1
}

/// What was traded since midnight UTC. An index has no volume.
pub fn day_volume(number: u32, time_us: i64) -> Option<u64> {
    let seconds = time_us.rem_euclid(DAY_US) / SECOND_US;
    (number != 0).then(|| seconds as u64 * volume_each_second(number))
}

/// The bars that start in the period, up to `now_us`.
pub fn bars(
    number: u32,
    size: BrokerBarSizeV1,
    from_us: i64,
    to_us: i64,
    now_us: i64,
) -> impl Iterator<Item = BrokerBarV1> {
    let (length, step) = match size {
        BrokerBarSizeV1::Second => (SECOND_US, SECOND_US),
        BrokerBarSizeV1::Minute => (MINUTE_US, SECOND_US),
        BrokerBarSizeV1::Day => (DAY_US, 5 * MINUTE_US),
    };
    let first = from_us.max(length).div_euclid(length)
        + i64::from(from_us.max(length).rem_euclid(length) != 0);
    let end = to_us.min(now_us);
    (first..)
        .map(move |place| place * length)
        .take_while(move |start| *start < end)
        .map(move |start| {
            let prices = (start..start + length)
                .step_by(step as usize)
                .map(|time| price_at(number, time));
            let (mut open, mut high, mut low, mut close) = (0, i64::MIN, i64::MAX, 0);
            for price in prices {
                if open == 0 {
                    open = price;
                }
                high = high.max(price);
                low = low.min(price);
                close = price;
            }
            BrokerBarV1 {
                time_us: start,
                open: text(open),
                high: text(high),
                low: text(low),
                close: text(close),
                volume: (number != 0)
                    .then(|| (length / SECOND_US) as u64 * volume_each_second(number)),
            }
        })
}
