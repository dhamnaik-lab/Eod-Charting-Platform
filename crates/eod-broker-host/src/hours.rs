//! Which live prices count: those of today, from Monday to Friday, within the
//! trading hours of their exchange.
//!
//! No hours are built in. They come from the broker's program, and hours that
//! the user has typed come before them, on the same clock. Without any, every
//! price counts.

use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

const MINUTE_US: i64 = 60_000_000;
const DAY_US: i64 = 1_440 * MINUTE_US;
/// How far the clock of the PC may be from that of the exchange at midnight.
const CLOCKS_APART_US: i64 = 5 * MINUTE_US;
/// 1 January 1970 was a Thursday, and a week begins with Monday here.
const FIRST_WEEKDAY: i64 = 3;

/// From a minute after midnight to the first one that no longer counts. An end
/// before the start is on the next day.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TradingSession {
    pub start_minute: u16,
    pub end_minute: u16,
}

impl TradingSession {
    /// Two different times of a day.
    pub fn is_valid(self) -> bool {
        self.start_minute < 1_440 && self.end_minute < 1_440 && self.start_minute != self.end_minute
    }
}

/// When an exchange trades, on a clock of its own.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TradingHours {
    pub utc_offset_minutes: i16,
    pub sessions: Vec<TradingSession>,
}

pub(crate) fn now_us() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| i64::try_from(elapsed.as_micros()).ok())
        .unwrap_or(0)
}

fn day_of(time_us: i64, utc_offset_minutes: i16) -> i64 {
    time_us
        .saturating_add(i64::from(utc_offset_minutes) * MINUTE_US)
        .div_euclid(DAY_US)
}

/// When the day of `now_us` ends on a clock.
pub(crate) fn end_of_day_us(now_us: i64, utc_offset_minutes: i16) -> i64 {
    (day_of(now_us, utc_offset_minutes) + 1) * DAY_US - i64::from(utc_offset_minutes) * MINUTE_US
}

pub(crate) fn is_today(time_us: i64, now_us: i64, utc_offset_minutes: i16) -> bool {
    let day = day_of(time_us, utc_offset_minutes);
    [-CLOCKS_APART_US, CLOCKS_APART_US]
        .iter()
        .any(|apart| day_of(now_us.saturating_add(*apart), utc_offset_minutes) == day)
}

impl TradingHours {
    /// Whether a price with this time counts at `now_us`.
    pub(crate) fn count(&self, time_us: i64, now_us: i64) -> bool {
        self.trades_at(time_us) && is_today(time_us, now_us, self.utc_offset_minutes)
    }

    /// Whether a bar of the past counts. Those of a Saturday or Sunday always
    /// do: a broker has them only for a special session.
    pub fn count_in_the_past(&self, time_us: i64) -> bool {
        let weekday = (day_of(time_us, self.utc_offset_minutes) + FIRST_WEEKDAY).rem_euclid(7);
        weekday >= 5 || self.trades_at(time_us)
    }

    fn trades_at(&self, time_us: i64) -> bool {
        let local = time_us.saturating_add(i64::from(self.utc_offset_minutes) * MINUTE_US);
        let (day, minute) = (
            local.div_euclid(DAY_US),
            local.rem_euclid(DAY_US) / MINUTE_US,
        );
        self.sessions.iter().any(|session| {
            let (start, end) = (
                i64::from(session.start_minute),
                i64::from(session.end_minute),
            );
            // After midnight, a session is still that of the day it began on.
            let began = if start < end {
                (start..end).contains(&minute).then_some(day)
            } else if minute >= start {
                Some(day)
            } else {
                (minute < end).then_some(day - 1)
            };
            began.is_some_and(|day| (day + FIRST_WEEKDAY).rem_euclid(7) < 5)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Monday, 28 December 2026, 00:00 in India.
    const MONDAY: i64 = 1_798_396_200 * 1_000_000;

    fn at(day: i64, hour: i64, minute: i64, second: i64) -> i64 {
        MONDAY + day * DAY_US + (hour * 60 + minute) * MINUTE_US + second * 1_000_000
    }

    fn india(sessions: &[(u16, u16)]) -> TradingHours {
        TradingHours {
            utc_offset_minutes: 330,
            sessions: sessions
                .iter()
                .map(|&(start_minute, end_minute)| TradingSession {
                    start_minute,
                    end_minute,
                })
                .collect(),
        }
    }

    #[test]
    fn only_prices_of_today_within_the_hours_count() {
        let hours = india(&[(555, 945)]);
        let counts = |time_us| hours.count(time_us, time_us + 1_000_000);
        for (time, expected) in [
            (at(0, 9, 14, 59), false),
            (at(0, 9, 15, 0), true),
            (at(0, 15, 44, 59), true),
            (at(0, 15, 45, 0), false),
            (at(0, 1, 39, 0), false),
            (at(4, 12, 35, 0), true),
            (at(5, 12, 35, 0), false),
            (at(6, 12, 35, 0), false),
            (at(7, 12, 35, 0), true),
            (at(-1, 12, 35, 0), false),
        ] {
            assert_eq!(counts(time), expected, "{time}");
        }
        // The last price of Friday, sent on Monday morning.
        assert!(!hours.count(at(-3, 15, 29, 59), at(0, 9, 20, 0)));
        // A time of tomorrow is wrong as well.
        assert!(!hours.count(at(1, 10, 0, 0), at(0, 10, 0, 0)));
    }

    #[test]
    fn a_break_and_a_session_over_midnight_are_known() {
        let hours = india(&[(540, 600), (1_020, 60)]);
        let counts = |time_us| hours.count(time_us, time_us);
        assert!(counts(at(0, 9, 30, 0)) && !counts(at(0, 12, 0, 0)));
        assert!(counts(at(0, 17, 0, 0)) && counts(at(1, 0, 59, 59)));
        assert!(!counts(at(1, 1, 0, 0)));
        // Friday's session ends on Saturday, and Sunday has none.
        assert!(counts(at(5, 0, 30, 0)) && !counts(at(5, 17, 0, 0)));
        assert!(!counts(at(0, 0, 30, 0)));
        // To midnight.
        assert!(india(&[(540, 0)]).count(at(0, 23, 59, 59), at(0, 23, 59, 59)));
    }

    #[test]
    fn midnight_forgives_two_clocks_that_differ_a_little() {
        assert!(is_today(at(0, 23, 59, 58), at(1, 0, 0, 3), 330));
        assert!(is_today(at(1, 0, 0, 1), at(0, 23, 59, 57), 330));
        assert!(!is_today(at(0, 23, 59, 58), at(1, 0, 6, 0), 330));
        assert_eq!(end_of_day_us(at(0, 18, 30, 0), 330), at(1, 0, 0, 0));
    }
}
