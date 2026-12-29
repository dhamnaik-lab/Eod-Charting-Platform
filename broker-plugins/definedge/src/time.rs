//! Indian time, as Definedge writes it in history, and the app's UTC.

pub const SECOND_US: i64 = 1_000_000;
pub const DAY_S: i64 = 86_400;
const INDIA_S: i64 = 19_800;

/// The time of this PC in seconds since 1970. Only for the end of a login, the
/// age of the list and the limits of history, **never for a price**.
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

/// When the day of this time began in India.
pub fn start_of_day(seconds: i64) -> i64 {
    last_time_of_day(seconds, 0, 0)
}

/// When a day such as `2026-12-29` began in India.
pub fn start_of_date(date: &str) -> Option<i64> {
    let number = |from: usize, to: usize| date.get(from..to)?.parse::<i64>().ok();
    let days = days_of(number(0, 4)?, number(5, 7)?, number(8, 10)?);
    Some(days * DAY_S - INDIA_S)
}

/// Reads `ddMMyyyyHHmm`, such as `241220260915`.
pub fn read_minute(text: &str) -> Option<i64> {
    if text.len() != 12 || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let number = |from: usize, to: usize| text[from..to].parse::<i64>().ok();
    let (day, month, year) = (number(0, 2)?, number(2, 4)?, number(4, 8)?);
    let (hour, minute) = (number(8, 10)?, number(10, 12)?);
    let days = days_of(year, month, day);
    // A day that does not exist, such as 31 February, comes back as another.
    if day_of(days) != (year, month, day) || hour > 23 || minute > 59 {
        return None;
    }
    Some(days * DAY_S + (hour * 60 + minute) * 60 - INDIA_S)
}

/// Writes the minute in which `seconds` is, as `ddMMyyyyHHmm`.
pub fn minute_text(seconds: i64) -> String {
    let local = seconds + INDIA_S;
    let (year, month, day) = day_of(local.div_euclid(DAY_S));
    let rest = local.rem_euclid(DAY_S);
    let (hour, minute) = (rest / 3_600, rest / 60 % 60);
    format!("{day:02}{month:02}{year:04}{hour:02}{minute:02}")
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
    use super::{last_time_of_day, minute_text, read_minute, DAY_S};

    /// 24 December 2026, 09:15 in India.
    const OPEN: i64 = 1_798_083_900;

    #[test]
    fn an_indian_minute_is_read_and_written() {
        assert_eq!(read_minute("241220260915"), Some(OPEN));
        assert_eq!(minute_text(OPEN + 59), "241220260915");
        for wrong in [
            "",
            "24122026091",
            "290220260915",
            "241320260915",
            "241220262415",
            "24-122260915",
            "2412202609é",
        ] {
            assert_eq!(read_minute(wrong), None, "{wrong}");
        }
        // Every sixth hour of 60 years, with all leap days and new years.
        for seconds in (0..60 * 366 * DAY_S).step_by(21_600) {
            assert_eq!(read_minute(&minute_text(seconds)), Some(seconds));
        }
    }

    #[test]
    fn a_login_ends_at_the_next_half_past_five() {
        let end = read_minute("241220260530").unwrap();
        assert_eq!(last_time_of_day(OPEN, 5, 30), end);
        assert_eq!(last_time_of_day(end, 5, 30), end);
        assert_eq!(last_time_of_day(end - 1, 5, 30), end - DAY_S);
        assert_eq!(last_time_of_day(OPEN, 7, 50), end + 8_400);
    }
}
