//! Indian times as DhamTaHub-X writes them, and the app's UTC microseconds.

pub const SECOND_US: i64 = 1_000_000;
const DAY_S: i64 = 86_400;
const INDIA_S: i64 = 19_800;

/// Reads a time such as `2026-12-24T09:15:00+05:30`.
pub fn read_time(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    let form = b"dddd-dd-ddTdd:dd:dd+dd:dd";
    let fits = bytes.len() == form.len()
        && bytes.iter().zip(form).all(|(byte, form)| match form {
            b'd' => byte.is_ascii_digit(),
            b'+' => matches!(byte, b'+' | b'-'),
            _ => byte == form,
        });
    if !fits {
        return None;
    }
    let number = |from: usize, to: usize| text[from..to].parse::<i64>().ok();
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
    let days = days_of(year, month, day);
    // A day that does not exist, such as 31 February, comes back as another.
    if day_of(days) != (year, month, day) || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let ahead = (number(20, 22)? * 60 + number(23, 25)?) * 60;
    let ahead = if bytes[19] == b'-' { -ahead } else { ahead };
    Some((days * DAY_S + (hour * 60 + minute) * 60 + second - ahead) * SECOND_US)
}

/// Writes a time in whole seconds as Indian time, such as `2026-12-24T09:15:00`.
pub fn india_text(seconds: i64) -> String {
    let local = seconds + INDIA_S;
    let (year, month, day) = day_of(local.div_euclid(DAY_S));
    let rest = local.rem_euclid(DAY_S);
    let (hour, minute, second) = (rest / 3_600, rest / 60 % 60, rest % 60);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}")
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
    use super::{india_text, read_time};

    #[test]
    fn an_indian_time_becomes_utc() {
        assert_eq!(read_time("1970-01-01T05:30:00+05:30"), Some(0));
        // 24 December 2026, 03:45 UTC.
        let open = Some(1_798_083_900_000_000);
        assert_eq!(read_time("2026-12-24T09:15:00+05:30"), open);
        assert_eq!(read_time("2026-12-24T03:45:00+00:00"), open);
        assert_eq!(read_time("2026-12-23T22:45:00-05:00"), open);
        assert!(read_time("2028-02-29T09:15:00+05:30").is_some());
        for wrong in [
            "",
            "2026-12-24T09:15:00",
            "2026-02-29T09:15:00+05:30",
            "2026-13-01T09:15:00+05:30",
            "2026-00-10T09:15:00+05:30",
            "2026-12-24T24:15:00+05:30",
            "2026-12-24 09:15:00+05:30",
            "2026-12-24T09:15:00é05:3",
        ] {
            assert_eq!(read_time(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn a_time_is_written_as_it_is_read() {
        assert_eq!(india_text(1_798_083_900), "2026-12-24T09:15:00");
        // Every sixth hour of 60 years, with all leap days and new years.
        for seconds in (0..60 * 366 * 86_400).step_by(21_600) {
            let text = format!("{}+05:30", india_text(seconds));
            assert_eq!(read_time(&text), Some(seconds * 1_000_000), "{text}");
        }
    }
}
