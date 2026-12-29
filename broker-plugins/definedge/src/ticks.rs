//! 1-second bars of the past. Definedge has none, so they are made here from
//! its ticks, and the ticks are not passed on. An answer has one line for each
//! tick, without a heading: seconds since 1970 in UTC, price, traded quantity,
//! open interest. Ticks of the same second are in the order of the lines.
//!
//! Its document says that it has the ticks of the last two sessions. Which day
//! that is depends on the holidays, so a period that is refused is asked for
//! again from the next midnight in India on.

use std::collections::{BTreeMap, HashMap};
use std::time::Instant;

use eod_broker_kit::broker::BrokerBarV1;
use eod_broker_kit::price_text;

use crate::history::{rounded, whole, Wanted};
use crate::time::{minute_text, now, start_of_day, DAY_S, SECOND_US};
use crate::web::{Problem, Web};

/// The first day whose ticks Definedge gave after it had refused an earlier
/// one, by exchange, since the start of the program.
pub type FirstDays = HashMap<String, i64>;

/// Prices are in the smallest units of the symbol's decimals.
struct Second {
    open: u64,
    high: u64,
    low: u64,
    close: u64,
    volume: u64,
}

/// The bars from `from_us` on and before `to_us`. A second without a tick has
/// none.
pub fn load(
    web: &mut Web,
    address: &str,
    session_key: &str,
    wanted: &Wanted,
    (from_us, to_us): (i64, i64),
    first_days: &mut FirstDays,
    until: Instant,
) -> Result<Vec<BrokerBarV1>, Problem> {
    let from = from_us.div_euclid(SECOND_US);
    // There, the end belongs to the period. In the app it does not.
    let end = (to_us - 1).div_euclid(SECOND_US).min(now());
    let path = wanted.place.replace('|', "/");
    let exchange = path.split('/').next().unwrap_or_default().to_string();
    let ask = |from: i64| {
        let address = format!(
            "{address}{path}/tick/{}/{}",
            minute_text(from),
            minute_text(end)
        );
        let answer = web.ask(&address, session_key, until)?;
        Ok(String::from_utf8_lossy(&answer.body).into_owned())
    };
    let mut first_day = first_days.get(&exchange).copied();
    let text = as_far_back(ask, (from, end), now(), &mut first_day)?;
    if let Some(first_day) = first_day {
        first_days.insert(exchange, first_day);
    }
    let bars = read(&text, wanted, (from, end))?;
    let within = |time: &i64| (from_us..to_us).contains(&(time * SECOND_US));
    Ok(bars
        .iter()
        .filter(|(time, _)| within(time))
        .map(|(time, second)| second.bar(*time, wanted))
        .collect())
}

/// The answer for a period, or for its part from a midnight on when Definedge
/// refuses the rest. Empty when all of it is too long ago.
fn as_far_back(
    mut ask: impl FnMut(i64) -> Result<String, Problem>,
    (from, end): (i64, i64),
    now: i64,
    first_day: &mut Option<i64>,
) -> Result<String, Problem> {
    let mut start = first_day.map_or(from, |day| from.max(day));
    let mut refused = None;
    while start <= end {
        match ask(start) {
            Err(problem) if problem.not_served => refused = Some(problem),
            Err(problem) => return Err(problem),
            Ok(text) => {
                // With a tick in it, the refusals before were about the time.
                if refused.is_some() && !text.trim().is_empty() {
                    *first_day = Some(start);
                }
                return Ok(text);
            }
        }
        start = start_of_day(start) + DAY_S;
    }
    match refused {
        // Even today was refused, so it is not because of the time.
        Some(problem) if now - end < DAY_S => Err(problem),
        _ => Ok(String::new()),
    }
}

/// The seconds of an answer, by their time.
fn read(
    text: &str,
    wanted: &Wanted,
    (from, end): (i64, i64),
) -> Result<BTreeMap<i64, Second>, Problem> {
    let mut seconds: BTreeMap<i64, Second> = BTreeMap::new();
    let mut lines = 0;
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        lines += 1;
        let Some((time, price, quantity)) = read_tick(line, wanted) else {
            continue;
        };
        // The period is asked for in whole minutes.
        if !(from - 60..=end + 60).contains(&time) {
            continue;
        }
        let second = seconds.entry(time).or_insert(Second {
            open: price,
            high: price,
            low: price,
            close: price,
            volume: 0,
        });
        second.high = second.high.max(price);
        second.low = second.low.min(price);
        second.close = price;
        second.volume = second.volume.saturating_add(quantity);
    }
    if lines > 0 && seconds.is_empty() {
        return Err("Definedge's past ticks have another form than expected.".into());
    }
    Ok(seconds)
}

/// Time, price and quantity. `None` for a line that is no tick.
fn read_tick(line: &str, wanted: &Wanted) -> Option<(i64, u64, u64)> {
    let mut columns = line.split(',').map(str::trim);
    let time = i64::try_from(whole(columns.next()?)?).ok()?;
    let price = rounded(columns.next()?, wanted.decimals)?;
    // An index has no volume, whatever is written there.
    let quantity = if wanted.is_index {
        0
    } else {
        whole(columns.next()?)?
    };
    Some((time, price, quantity))
}

impl Second {
    fn bar(&self, time: i64, wanted: &Wanted) -> BrokerBarV1 {
        let text = |price| price_text(price, wanted.decimals);
        BrokerBarV1 {
            time_us: time * SECOND_US,
            open: text(self.open),
            high: text(self.high),
            low: text(self.low),
            close: text(self.close),
            volume: (!wanted.is_index).then_some(self.volume),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use eod_broker_kit::broker::BrokerBarSizeV1;

    /// 24 December 2026, 09:15 in India.
    const OPEN: i64 = 1_798_083_900;

    fn wanted(is_index: bool) -> Wanted<'static> {
        Wanted {
            place: "NSE|2885",
            is_index,
            decimals: 2,
            size: BrokerBarSizeV1::Second,
        }
    }

    fn bars(text: &str, is_index: bool) -> Vec<BrokerBarV1> {
        let wanted = wanted(is_index);
        let seconds = read(text, &wanted, (OPEN, OPEN + 60)).unwrap();
        let bars = seconds.iter().map(|(time, one)| one.bar(*time, &wanted));
        bars.collect()
    }

    #[test]
    fn several_ticks_of_one_second_are_one_bar() {
        let text = format!(
            "{OPEN},100.5,10,0\r\n{OPEN},101.0004,5,0\n{OPEN},99.75,1,0\n{OPEN},100.25,4,0\n\
             wrong\n{},100.3,7,0\n",
            OPEN + 2
        );
        let bars = bars(&text, false);
        // The second between them has no tick, and so no bar.
        assert_eq!(bars.len(), 2);
        let one = &bars[0];
        assert_eq!(one.time_us, OPEN * SECOND_US);
        assert_eq!(
            [&one.open, &one.high, &one.low, &one.close],
            ["100.50", "101.00", "99.75", "100.25"]
        );
        assert_eq!((one.volume, bars[1].volume), (Some(20), Some(7)));
        assert_eq!(bars[1].time_us, (OPEN + 2) * SECOND_US);
    }

    #[test]
    fn an_index_has_no_volume() {
        for line in ["26001.5,0,0", "26001.5,,", "26001.5"] {
            let bars = bars(&format!("{OPEN},{line}\n"), true);
            assert_eq!((bars.len(), bars[0].volume), (1, None), "{line}");
        }
    }

    #[test]
    fn an_answer_of_another_form_is_said() {
        let period = (OPEN, OPEN + 60);
        assert!(read("\n", &wanted(false), period).unwrap().is_empty());
        // Milliseconds, a date, and no ticks at all.
        for text in [
            format!("{OPEN}000,1,1,0"),
            "241220260915,1,1,0".to_string(),
            "No data".to_string(),
        ] {
            assert!(read(&text, &wanted(false), period).is_err(), "{text}");
        }
    }

    /// Definedge serves nothing before `first`. The answer is the start that
    /// was served, and how often it was asked.
    fn looked_for(
        first: i64,
        period: (i64, i64),
        now: i64,
        day: &mut Option<i64>,
    ) -> (Result<String, String>, usize) {
        let mut asked = 0;
        let ask = |from: i64| {
            asked += 1;
            if from < first {
                return Err(Problem {
                    not_served: true,
                    ..Problem::from("too early")
                });
            }
            Ok(from.to_string())
        };
        let answer = as_far_back(ask, period, now, day).map_err(|problem| problem.text);
        (answer, asked)
    }

    #[test]
    fn it_begins_with_the_first_day_that_definedge_has() {
        let (now, today) = (OPEN + 3_600, start_of_day(OPEN));
        let first = today - DAY_S;
        let mut day = None;
        let period = (now - 3 * DAY_S, now);
        let (answer, asked) = looked_for(first, period, now, &mut day);
        assert_eq!((answer.unwrap(), asked), (first.to_string(), 3));
        // From then on, one question, or none for what is older.
        let (answer, asked) = looked_for(first, period, now, &mut day);
        assert_eq!((answer.unwrap(), asked), (first.to_string(), 1));
        let older = (now - 6 * DAY_S, now - 3 * DAY_S);
        let (answer, asked) = looked_for(first, older, now, &mut day);
        assert_eq!((answer.unwrap(), asked), (String::new(), 0));

        // It is refused for another reason than the time.
        let (answer, _) = looked_for(i64::MAX, period, now, &mut None);
        assert_eq!(answer.unwrap_err(), "too early");
        let (answer, _) = looked_for(i64::MAX, older, now, &mut None);
        assert_eq!(answer.unwrap(), "");
    }
}
