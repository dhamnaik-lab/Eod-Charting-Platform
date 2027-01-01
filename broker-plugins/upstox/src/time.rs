//! Days in India, as Upstox writes them, and the app's UTC.

pub const SECOND_US: i64 = 1_000_000;
pub const DAY_S: i64 = 86_400;
const INDIA_S: i64 = 19_800;

/// The time of this PC in seconds since 1970. Only for the end of the token,
/// the age of the list and what "today" is, **never for a price**.
pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |time| time.as_secs() as i64)
}

/// The last time before or at `now` when it was this time of day in India.
pub fn last_time_of_day(now: i64, hour: i64, minute: i64) -> i64 {
    let shift = INDIA_S - (hour * 60 + minute) * 60;
    (now + shift).div_euclid(DAY_S) * DAY_S - shift
}

/// A day in India, counted from 1 January 1970.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Day(i64);

impl Day {
    /// The day of a time in seconds since 1970.
    pub fn of(seconds: i64) -> Self {
        Self((seconds + INDIA_S).div_euclid(DAY_S))
    }

    pub fn new(year: i64, month: i64, day: i64) -> Self {
        Self(days_of(year, month, day))
    }

    /// When it begins, in seconds since 1970.
    pub fn start(self) -> i64 {
        self.0 * DAY_S - INDIA_S
    }

    pub fn before(self) -> Self {
        Self(self.0 - 1)
    }

    /// The first day of the longest period that ends with this day and has no
    /// more than this many months. A day that a month does not have, such as
    /// 30 February, makes it some days shorter.
    pub fn first_of_months(self, months: i64) -> Self {
        let (year, month, day) = day_of(self.0);
        let month = year * 12 + month - 1 - months;
        Self(days_of(month.div_euclid(12), month.rem_euclid(12) + 1, day) + 1)
    }

    /// Such as `2026-12-24`.
    pub fn text(self) -> String {
        let (year, month, day) = day_of(self.0);
        format!("{year:04}-{month:02}-{day:02}")
    }
}

/// Reads a time such as `2026-12-24T09:15:00+05:30` as seconds since 1970.
pub fn read_time(text: &str) -> Option<i64> {
    let form = text.len() == 25
        && text
            .bytes()
            .enumerate()
            .all(|(place, byte)| match (place, byte) {
                (4 | 7, b'-') | (10, b'T') | (13 | 16 | 22, b':') | (19, b'+' | b'-') => true,
                (4 | 7 | 10 | 13 | 16 | 19 | 22, _) => false,
                (_, byte) => byte.is_ascii_digit(),
            });
    if !form {
        return None;
    }
    let number = |from: usize, to: usize| text[from..to].parse::<i64>().ok();
    let date = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let days = days_of(date.0, date.1, date.2);
    let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
    // A day that does not exist, such as 31 February, comes back as another.
    if day_of(days) != date || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let ahead = (number(20, 22)? * 60 + number(23, 25)?) * 60;
    let ahead = if &text[19..20] == "-" { -ahead } else { ahead };
    Some(days * DAY_S + hour * 3_600 + minute * 60 + second - ahead)
}

/// Days since 1 January 1970. The year is counted from March, so that the day
/// that a leap year has more is its last one.
fn days_of(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    year * 365 + year.div_euclid(4) - year.div_euclid(100) + year.div_euclid(400) + day_of_year
        - 719_468
}

fn day_of(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    let era = days.div_euclid(146_097);
    let day = days.rem_euclid(146_097);
    let year = (day - day / 1_460 + day / 36_524 - day / 146_096) / 365;
    let day_of_year = day - (365 * year + year / 4 - year / 100);
    let month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month + 2) / 5 + 1;
    let month = if month < 10 { month + 3 } else { month - 9 };
    (year + era * 400 + i64::from(month <= 2), month, day)
}

#[cfg(test)]
mod tests {
    use super::{last_time_of_day, read_time, Day, DAY_S};

    /// 24 December 2026, 09:15 in India.
    const OPEN: i64 = 1_798_083_900;

    #[test]
    fn a_time_with_its_zone_is_read() {
        assert_eq!(read_time("2026-12-24T09:15:00+05:30"), Some(OPEN));
        assert_eq!(read_time("2026-12-24T03:45:00+00:00"), Some(OPEN));
        assert_eq!(read_time("2026-12-23T22:45:00-05:00"), Some(OPEN));
        for wrong in [
            "",
            "2026-12-24",
            "2026-12-24T09:15:00",
            "2026-02-30T09:15:00+05:30",
            "2026-12-24T24:15:00+05:30",
            "2026-12-24 09:15:00+05:30",
            "2026-12-24T09:15:0é+05:3",
        ] {
            assert_eq!(read_time(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn a_day_is_one_in_india() {
        let day = Day::of(OPEN);
        assert_eq!(
            (day, day.text().as_str()),
            (Day::new(2026, 12, 24), "2026-12-24")
        );
        assert_eq!(day.start(), OPEN - 33_300);
        assert_eq!(Day::of(day.start() - 1), day.before());
        // Every day of 60 years.
        for seconds in (0..60 * 366 * DAY_S).step_by(DAY_S as usize) {
            let text = format!("{}T05:30:00+05:30", Day::of(seconds).text());
            assert_eq!(read_time(&text), Some(seconds));
        }
        assert_eq!(last_time_of_day(OPEN, 6, 30), OPEN - 9_900);
        assert_eq!(last_time_of_day(OPEN, 9, 30), OPEN + 900 - DAY_S);
    }

    #[test]
    fn a_period_is_never_longer_than_its_months() {
        for (last, months, first) in [
            ((2026, 12, 31), 1, "2026-12-02"),
            ((2026, 12, 24), 1, "2026-11-25"),
            ((2027, 1, 5), 1, "2026-12-06"),
            // There is no 30 February.
            ((2026, 3, 30), 1, "2026-03-03"),
            ((2026, 3, 1), 1, "2026-02-02"),
            ((2026, 12, 24), 120, "2016-12-25"),
        ] {
            let last = Day::new(last.0, last.1, last.2);
            assert_eq!(last.first_of_months(months).text(), first);
        }
    }
}
