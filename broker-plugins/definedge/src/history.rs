//! 1-minute and daily bars of the past; those of a second are in `ticks.rs`.
//! An answer has one line for each bar, without a heading: time, open, high, low, close, volume.
//!
//! The time of a minute is its start. Minutes are as they were traded, and the
//! days of NSE are adjusted for splits and bonuses. Past prices have small errors, such as
//! 12345.8516 for 12345.85, so they are rounded to the decimals of the symbol.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use eod_broker_kit::broker::{price_from_text, BrokerBarSizeV1, BrokerBarV1};
use eod_broker_kit::price_text;

use crate::ticks::{self, FirstDays};
use crate::time::{minute_text, now, read_minute, start_of_day, DAY_S, SECOND_US};
use crate::web::{Problem, Web};

/// Definedge's document says that it has minutes of about 150 days and refuses
/// a period that begins earlier. This is only where to go on after a refusal.
const DOCUMENTED_MINUTES: i64 = 149 * DAY_S;
/// The same for days: "up to 20 years".
const DOCUMENTED_DAYS: i64 = 20 * 365 * DAY_S;
/// So that one answer stays small enough. About 22,000 bars.
const AT_ONCE: i64 = 60 * DAY_S;
/// Without this much time left, it is not looked for any further.
const TIME_TO_LOOK: Duration = Duration::from_secs(20);
/// A price has 8 decimals at most.
const MOST_DECIMALS: usize = 8;

/// What is asked for. `place` is Definedge's name of the symbol, such as
/// `NSE|2885`.
pub struct Wanted<'a> {
    pub place: &'a str,
    pub is_index: bool,
    /// Of a price of this symbol.
    pub decimals: usize,
    pub size: BrokerBarSizeV1,
}

/// How far back Definedge answers, in seconds, as it was found out since the
/// start of the program. `None` while nothing was refused.
#[derive(Default)]
pub struct Reach {
    minutes: Option<i64>,
    days: Option<i64>,
    ticks: FirstDays,
}

/// Two, or more where the smallest step of the price has more.
pub fn decimals_of(price_step: Option<&str>) -> usize {
    let part = price_step.and_then(|step| step.split_once('.'));
    let decimals = part.map_or(0, |(_, part)| part.trim_end_matches('0').len());
    decimals.clamp(2, MOST_DECIMALS)
}

/// The bars from `from_us` on and before `to_us`.
pub fn load(
    web: &mut Web,
    address: &str,
    session_key: &str,
    wanted: &Wanted,
    (from_us, to_us): (i64, i64),
    reach: &mut Reach,
    until: Instant,
) -> Result<Vec<BrokerBarV1>, Problem> {
    let mut bars = BTreeMap::new();
    let (word, documented, exact, at_once, reach) = match wanted.size {
        BrokerBarSizeV1::Minute => (
            "minute",
            DOCUMENTED_MINUTES,
            DAY_S,
            AT_ONCE,
            &mut reach.minutes,
        ),
        BrokerBarSizeV1::Day => (
            "day",
            DOCUMENTED_DAYS,
            30 * DAY_S,
            i64::MAX / 2,
            &mut reach.days,
        ),
        BrokerBarSizeV1::Second => {
            let (period, days) = ((from_us, to_us), &mut reach.ticks);
            return ticks::load(web, address, session_key, wanted, period, days, until);
        }
    };
    let mut from = from_us.div_euclid(SECOND_US);
    // There, the end belongs to the period. In the app it does not.
    let to = (to_us - 1).div_euclid(SECOND_US).min(now());
    let path = wanted.place.replace('|', "/");
    while from <= to {
        let end = to.min(from + at_once);
        let ask = |from: i64| {
            let address = format!(
                "{address}{path}/{word}/{}/{}",
                minute_text(from),
                minute_text(end)
            );
            let answer = web.ask(&address, session_key, until)?;
            Ok(String::from_utf8_lossy(&answer.body).into_owned())
        };
        let text = as_far_back(ask, (from, end), now(), (documented, exact), reach, until)?;
        read(&text, wanted, &mut bars)?;
        from = end + 60;
    }
    let within = |bar: &BrokerBarV1| (from_us..to_us).contains(&bar.time_us);
    Ok(bars.into_values().filter(within).collect())
}

/// The answer for a period, or for as much of it as Definedge serves. It refuses
/// a period as a whole that begins too early. How far back it goes is then
/// looked for, once for a start of the program. Empty when nothing is served.
fn as_far_back(
    mut ask: impl FnMut(i64) -> Result<String, Problem>,
    (from, end): (i64, i64),
    now: i64,
    (documented, exact): (i64, i64),
    reach: &mut Option<i64>,
    until: Instant,
) -> Result<String, Problem> {
    let from = reach.map_or(from, |back| from.max(now - back));
    if from > end {
        return Ok(String::new());
    }
    let refused = match ask(from) {
        Err(problem) if problem.not_served => problem,
        answer => return answer,
    };
    let start = now - documented;
    if start <= from {
        // It is not because of the time.
        return Err(refused);
    }
    // `end` stands for a start that nobody asks for.
    let (mut too_early, mut served, mut best) = (from, end, None);
    if start < end {
        match ask(start) {
            Ok(text) => (served, best) = (start, Some(text)),
            Err(problem) if problem.not_served => too_early = start,
            Err(problem) => return Err(problem),
        }
    }
    while served - too_early > exact {
        if until.saturating_duration_since(Instant::now()) < TIME_TO_LOOK {
            // Not looked for to the end, so it is not remembered.
            return Ok(best.unwrap_or_default());
        }
        let middle = too_early + (served - too_early) / 2;
        match ask(middle) {
            Ok(text) => (served, best) = (middle, Some(text)),
            Err(problem) if problem.not_served => too_early = middle,
            Err(problem) => return Err(problem),
        }
    }
    match best {
        Some(text) => {
            *reach = Some(now - served);
            Ok(text)
        }
        // Every start of a period of today was refused, so it is not the time.
        None if now - end < DAY_S => Err(refused),
        None => {
            *reach = Some(now - end);
            Ok(String::new())
        }
    }
}

fn read(text: &str, wanted: &Wanted, bars: &mut BTreeMap<i64, BrokerBarV1>) -> Result<(), Problem> {
    let mut lines = text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .peekable();
    let empty = lines.peek().is_none();
    let mut found = false;
    for bar in lines.filter_map(|line| read_bar(line, wanted)) {
        bars.insert(bar.time_us, bar);
        found = true;
    }
    if !empty && !found {
        return Err("Definedge's history has another form than expected.".into());
    }
    Ok(())
}

/// `None` for a line that is no possible bar. The app would refuse all bars
/// because of it.
fn read_bar(line: &str, wanted: &Wanted) -> Option<BrokerBarV1> {
    let columns: Vec<_> = line.split(',').map(str::trim).collect();
    let [time, open, high, low, close, volume, ..] = columns[..] else {
        return None;
    };
    let value = |text| rounded(text, wanted.decimals);
    let (first, last) = (value(open)?, value(close)?);
    let (low, high) = (value(low)?, value(high)?);
    if low > first.min(last) || high < first.max(last) {
        return None;
    }
    let text = |price| price_text(price, wanted.decimals);
    let start = read_minute(time)?;
    let is_day = wanted.size == BrokerBarSizeV1::Day;
    Some(BrokerBarV1 {
        time_us: SECOND_US * if is_day { start_of_day(start) } else { start },
        open: text(first),
        high: text(high),
        low: text(low),
        close: text(last),
        volume: match volume.split_once('.') {
            _ if wanted.is_index => None,
            // After a split, an adjusted volume need not be whole.
            Some((units, _)) if is_day => whole(units),
            _ => whole(volume),
        },
    })
}

/// The price in the smallest units of so many decimals. A half goes up.
pub fn rounded(text: &str, decimals: usize) -> Option<u64> {
    let unit = 10_i64.pow((MOST_DECIMALS - decimals) as u32);
    let price = price_from_text(text)?.checked_add(unit / 2)? / unit;
    u64::try_from(price).ok().filter(|price| *price > 0)
}

/// A number of shares. It may be written with a decimal point.
pub fn whole(text: &str) -> Option<u64> {
    let (whole, part) = text.split_once('.').unwrap_or((text, ""));
    let zeros = part.bytes().all(|byte| byte == b'0');
    let digits = !whole.is_empty() && whole.bytes().all(|byte| byte.is_ascii_digit());
    (zeros && digits).then(|| whole.parse().ok()).flatten()
}

#[cfg(test)]
mod tests {
    use super::{as_far_back, decimals_of, read, read_bar, whole, Problem, Wanted, DAY_S};
    use eod_broker_kit::broker::BrokerBarSizeV1::{self, Day, Minute};
    use std::collections::BTreeMap;
    use std::time::{Duration, Instant};

    fn wanted(size: BrokerBarSizeV1, is_index: bool) -> Wanted<'static> {
        Wanted {
            place: "NSE|2885",
            is_index,
            decimals: 2,
            size,
        }
    }

    #[test]
    fn a_past_price_loses_its_small_error() {
        let line = "241220260915,12345.8516,12346.0039,12345.7461,12345.8496,1";
        let bar = read_bar(line, &wanted(Minute, true)).unwrap();
        let prices = [&bar.open, &bar.high, &bar.low, &bar.close];
        assert_eq!(prices, ["12345.85", "12346.00", "12345.75", "12345.85"]);
        for (step, decimals) in [(None, 2), (Some("0.05"), 2), (Some("1"), 2)] {
            assert_eq!(decimals_of(step), decimals);
        }
        assert_eq!(decimals_of(Some("0.0025")), 4);
    }

    /// Definedge serves `real` days, and its document says 149.
    fn looked_for(real: i64, days: (i64, i64), reach: &mut Option<i64>) -> (String, usize) {
        let now = 20_000 * DAY_S;
        let mut asked = 0;
        let ask = |from: i64| {
            asked += 1;
            if now - from > real * DAY_S {
                return Err(Problem {
                    not_served: true,
                    ..Problem::from("too early")
                });
            }
            Ok(((now - from) / DAY_S).to_string())
        };
        let until = Instant::now() + Duration::from_secs(60);
        let period = (now - days.0 * DAY_S, now - days.1 * DAY_S);
        let text = as_far_back(ask, period, now, (149 * DAY_S, DAY_S), reach, until).unwrap();
        (text, asked)
    }

    #[test]
    fn it_goes_back_as_far_as_definedge_answers() {
        // As the document says.
        let mut reach = None;
        assert_eq!(looked_for(150, (120, 60), &mut reach), ("120".into(), 1));
        let (text, asked) = looked_for(150, (180, 120), &mut reach);
        assert!(["149", "150"].contains(&text.as_str()), "{text}");
        assert!(asked < 9);
        // From then on it is known: one question, or none.
        assert_eq!(looked_for(150, (180, 120), &mut reach).1, 1);
        assert_eq!(looked_for(150, (240, 180), &mut reach), (String::new(), 0));
        // It has more than it says: nothing is cut off.
        let mut reach = None;
        assert_eq!(looked_for(400, (240, 180), &mut reach), ("240".into(), 1));
        let (text, _) = looked_for(400, (420, 360), &mut reach);
        assert!(["399", "400"].contains(&text.as_str()), "{text}");
        // It has less.
        let mut reach = None;
        let (text, _) = looked_for(130, (180, 100), &mut reach);
        assert!(["129", "130"].contains(&text.as_str()), "{text}");
    }

    #[test]
    fn a_day_starts_at_midnight_in_india() {
        for time in ["241220260000", "241220260915"] {
            let line = format!("{time},10,11,9,10.5,900.5");
            let bar = read_bar(&line, &wanted(Day, false)).unwrap();
            assert_eq!(bar.time_us, 1_798_050_600_000_000);
            assert_eq!(bar.volume, Some(900));
        }
    }

    #[test]
    fn a_line_becomes_a_bar() {
        let bar = read_bar(
            "241220260915,1234.05,1236,1233.5,1235.15,900\r",
            &wanted(Minute, false),
        )
        .unwrap();
        assert_eq!(bar.time_us, 1_798_083_900_000_000);
        assert_eq!((bar.open.as_str(), bar.volume), ("1234.05", Some(900)));
        assert_eq!(
            read_bar("241220260915,1,1,1,1,0", &wanted(Minute, true))
                .unwrap()
                .volume,
            None
        );
        for wrong in [
            "241220260915,10.5,10.6,10.25,10.75,1",
            "241220260915,10.5,11,10.6,10.75,1",
            "241220260915,0,11,0,10.75,1",
            "24-12-2026,10.5,11,10.25,10.75,1",
            "241220260915,10.5,11,10.25,10.75",
        ] {
            assert_eq!(read_bar(wrong, &wanted(Minute, false)), None, "{wrong}");
        }
    }

    #[test]
    fn an_answer_of_another_form_is_said() {
        let mut bars = BTreeMap::new();
        assert!(read("", &wanted(Minute, false), &mut bars).is_ok());
        assert!(read("\n", &wanted(Minute, false), &mut bars).is_ok());
        assert!(read("No data\n", &wanted(Minute, false), &mut bars).is_err());
        // One wrong line does not lose the others.
        let text = "241220260915,1,1,1,1,1\nwrong\n";
        assert!(read(text, &wanted(Minute, false), &mut bars).is_ok());
        assert_eq!(bars.len(), 1);
    }

    #[test]
    fn a_volume_is_a_whole_number() {
        assert_eq!(whole("900"), Some(900));
        assert_eq!(whole("900.00"), Some(900));
        assert_eq!(
            [whole("9.5"), whole("-1"), whole(""), whole("x")],
            [None; 4]
        );
    }
}
