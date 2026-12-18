// Intraday settings and the time frame model (IEOD-01, phase I2).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, sections 5,
// 6.1 and 6.2.
//
// This module is pure arithmetic on UTC microseconds. It reads no file, no
// database and no clock, and nothing in the app calls it yet, so phase I2
// changes no behaviour.
//
// No market is built in. Trading hours, the day start, the first day of the
// week and the market's offset from UTC are all values of `IntradaySettings`,
// and a neutral setting shows 24 hours with no session.
//
// The renderer holds the same rules in src/features/intraday/. Both sides run
// the hand-checked cases of intraday_time_vectors.txt, which sits beside this
// file, so the two cannot drift apart unnoticed.

use super::intraday_format::{
    civil_from_days, utc_day_number, MICROS_PER_DAY, MICROS_PER_MINUTE, MICROS_PER_SECOND,
};

pub const MINUTES_PER_DAY: u16 = 1_440;
/// A market's offset from UTC is a multiple of this many minutes.
pub const UTC_OFFSET_STEP_MINUTES: i16 = 15;
/// -12:00, the most western offset in use.
pub const MIN_UTC_OFFSET_MINUTES: i16 = -720;
/// +14:00, the most eastern offset in use.
pub const MAX_UTC_OFFSET_MINUTES: i16 = 840;

// ---------------------------------------------------------------------------
// Time frames (design section 6.1)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TimeFrameUnit {
    Tick,
    Second,
    Minute,
    Hour,
    Day,
    Week,
    Month,
    Quarter,
    Year,
    Range,
}

impl TimeFrameUnit {
    pub const ALL: [TimeFrameUnit; 10] = [
        TimeFrameUnit::Tick,
        TimeFrameUnit::Second,
        TimeFrameUnit::Minute,
        TimeFrameUnit::Hour,
        TimeFrameUnit::Day,
        TimeFrameUnit::Week,
        TimeFrameUnit::Month,
        TimeFrameUnit::Quarter,
        TimeFrameUnit::Year,
        TimeFrameUnit::Range,
    ];

    /// The unit's letter in the text form. Lower-case `m` is minutes and
    /// upper-case `M` is months.
    pub fn suffix(self) -> char {
        match self {
            TimeFrameUnit::Tick => 't',
            TimeFrameUnit::Second => 's',
            TimeFrameUnit::Minute => 'm',
            TimeFrameUnit::Hour => 'h',
            TimeFrameUnit::Day => 'D',
            TimeFrameUnit::Week => 'W',
            TimeFrameUnit::Month => 'M',
            TimeFrameUnit::Quarter => 'Q',
            TimeFrameUnit::Year => 'Y',
            TimeFrameUnit::Range => 'r',
        }
    }

    pub fn from_suffix(suffix: char) -> Option<TimeFrameUnit> {
        TimeFrameUnit::ALL
            .into_iter()
            .find(|unit| unit.suffix() == suffix)
    }

    pub fn name(self) -> &'static str {
        match self {
            TimeFrameUnit::Tick => "tick",
            TimeFrameUnit::Second => "second",
            TimeFrameUnit::Minute => "minute",
            TimeFrameUnit::Hour => "hour",
            TimeFrameUnit::Day => "day",
            TimeFrameUnit::Week => "week",
            TimeFrameUnit::Month => "month",
            TimeFrameUnit::Quarter => "quarter",
            TimeFrameUnit::Year => "year",
            TimeFrameUnit::Range => "range",
        }
    }

    /// The largest count the unit takes. A quarter and a year exist once each,
    /// as today's `Q` and `Y`; longer spans are written in months.
    pub fn max_count(self) -> u32 {
        match self {
            TimeFrameUnit::Tick | TimeFrameUnit::Range => 10_000,
            TimeFrameUnit::Second => 3_599,
            TimeFrameUnit::Minute => 1_439,
            TimeFrameUnit::Hour => 23,
            TimeFrameUnit::Day => 365,
            TimeFrameUnit::Week => 52,
            TimeFrameUnit::Month => 12,
            TimeFrameUnit::Quarter | TimeFrameUnit::Year => 1,
        }
    }
}

/// What a time frame's bars are built from (design section 6.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BarSource {
    Ticks,
    MinuteBars,
    DailyFile,
}

/// A count and a unit, always inside the unit's limits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TimeFrame {
    count: u32,
    unit: TimeFrameUnit,
}

impl TimeFrame {
    pub fn new(count: u32, unit: TimeFrameUnit) -> Result<TimeFrame, String> {
        if count == 0 || count > unit.max_count() {
            return Err(format!(
                "Invalid time frame: {count} {}; expected 1 to {}.",
                unit.name(),
                unit.max_count()
            ));
        }
        Ok(TimeFrame { count, unit })
    }

    pub fn count(self) -> u32 {
        self.count
    }

    pub fn unit(self) -> TimeFrameUnit {
        self.unit
    }

    /// Reads the text form: `100t`, `30s`, `7m`, `2h`, `3D`, `2W`, `6M`, `10r`.
    /// The letters `D`, `W`, `M`, `Q` and `Y` alone are today's saved values
    /// and mean 1 day, week, month, quarter and year.
    pub fn parse(text: &str) -> Result<TimeFrame, String> {
        let invalid = || format!("Invalid time frame {text:?}.");
        let suffix = text.chars().next_back().ok_or_else(invalid)?;
        let unit = TimeFrameUnit::from_suffix(suffix).ok_or_else(invalid)?;
        let digits = &text[..text.len() - suffix.len_utf8()];
        if digits.is_empty() {
            return match unit {
                TimeFrameUnit::Day
                | TimeFrameUnit::Week
                | TimeFrameUnit::Month
                | TimeFrameUnit::Quarter
                | TimeFrameUnit::Year => TimeFrame::new(1, unit),
                _ => Err(invalid()),
            };
        }
        if digits.len() > 5
            || digits.starts_with('0')
            || !digits.bytes().all(|b| b.is_ascii_digit())
        {
            return Err(invalid());
        }
        let count = digits.parse::<u32>().map_err(|_| invalid())?;
        TimeFrame::new(count, unit).map_err(|_| invalid())
    }

    /// The text form with its count, such as `1D` or `30s`.
    pub fn to_text(self) -> String {
        format!("{}{}", self.count, self.unit.suffix())
    }

    /// `D`, `W`, `M`, `Q` or `Y` for the five time frames the app has today.
    pub fn legacy_letter(self) -> Option<char> {
        match (self.count, self.unit) {
            (1, TimeFrameUnit::Day)
            | (1, TimeFrameUnit::Week)
            | (1, TimeFrameUnit::Month)
            | (1, TimeFrameUnit::Quarter)
            | (1, TimeFrameUnit::Year) => Some(self.unit.suffix()),
            _ => None,
        }
    }

    /// One form for time frames that give the same bars: 3 months is a
    /// quarter, 12 months is a year, and whole hours of minutes are hours.
    pub fn normalized(self) -> TimeFrame {
        let (count, unit) = match (self.count, self.unit) {
            (3, TimeFrameUnit::Month) => (1, TimeFrameUnit::Quarter),
            (12, TimeFrameUnit::Month) => (1, TimeFrameUnit::Year),
            (minutes, TimeFrameUnit::Minute) if minutes % 60 == 0 => {
                (minutes / 60, TimeFrameUnit::Hour)
            }
            other => other,
        };
        TimeFrame { count, unit }
    }

    pub fn source(self) -> BarSource {
        match self.unit {
            TimeFrameUnit::Tick | TimeFrameUnit::Second | TimeFrameUnit::Range => BarSource::Ticks,
            TimeFrameUnit::Minute | TimeFrameUnit::Hour => BarSource::MinuteBars,
            TimeFrameUnit::Day
            | TimeFrameUnit::Week
            | TimeFrameUnit::Month
            | TimeFrameUnit::Quarter
            | TimeFrameUnit::Year => BarSource::DailyFile,
        }
    }

    pub fn is_intraday(self) -> bool {
        self.source() != BarSource::DailyFile
    }

    /// The bar length for second, minute and hour time frames. Other units
    /// have no fixed length.
    pub fn fixed_seconds(self) -> Option<u32> {
        match self.unit {
            TimeFrameUnit::Second => Some(self.count),
            TimeFrameUnit::Minute => Some(self.count * 60),
            TimeFrameUnit::Hour => Some(self.count * 3_600),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------
// Intraday settings (design section 5.2)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionFilter {
    Show24Hours,
    DaySessionOnly,
    NightSessionOnly,
    DayAndNightSessions,
}

/// A session's start and end as minutes after midnight on the market's clock.
/// `00:00` to `00:00` means the session is not set.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionHours {
    pub start_minute: u16,
    pub end_minute: u16,
}

impl SessionHours {
    pub const NOT_SET: SessionHours = SessionHours {
        start_minute: 0,
        end_minute: 0,
    };

    pub fn is_set(self) -> bool {
        self.start_minute != self.end_minute
    }

    /// Whether a time of day, in microseconds after midnight on the market's
    /// clock, lies inside the session. The start is inside, the end is not.
    fn contains(self, time_of_day_us: i64) -> bool {
        if !self.is_set() {
            return false;
        }
        let start = i64::from(self.start_minute) * MICROS_PER_MINUTE;
        let end = i64::from(self.end_minute) * MICROS_PER_MINUTE;
        if start < end {
            time_of_day_us >= start && time_of_day_us < end
        } else {
            time_of_day_us >= start || time_of_day_us < end
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DailyBarsUse {
    /// Midnight to midnight on the market's clock.
    ExchangeTime,
    /// Midnight to midnight on the PC's clock.
    LocalTime,
    /// From the start of the night session to the end of the day session.
    SessionTimes,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Weekday {
    Monday,
    Tuesday,
    Wednesday,
    Thursday,
    Friday,
    Saturday,
    Sunday,
}

impl Weekday {
    pub const ALL: [Weekday; 7] = [
        Weekday::Monday,
        Weekday::Tuesday,
        Weekday::Wednesday,
        Weekday::Thursday,
        Weekday::Friday,
        Weekday::Saturday,
        Weekday::Sunday,
    ];

    /// 0 for Monday to 6 for Sunday.
    pub fn index(self) -> i64 {
        self as i64
    }

    /// The weekday of a day counted from 1 January 1970, which was a Thursday.
    pub fn of_day_number(day_number: i64) -> Weekday {
        Weekday::ALL[(day_number + 3).rem_euclid(7) as usize]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DailyChartsRead {
    DailyFileWhenPresent,
    AlwaysIntraday,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BarTimeShows {
    Start,
    End,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IntradaySettings {
    pub filtering: SessionFilter,
    pub filter_weekends: bool,
    pub day_session: SessionHours,
    pub night_session: SessionHours,
    pub daily_bars_use: DailyBarsUse,
    pub first_day_of_week: Weekday,
    pub market_utc_offset_minutes: i16,
    pub daily_charts_read: DailyChartsRead,
    pub bar_time_shows: BarTimeShows,
}

impl IntradaySettings {
    /// What a new database starts with: 24 hours, no session, no market.
    pub fn neutral(market_utc_offset_minutes: i16) -> IntradaySettings {
        IntradaySettings {
            filtering: SessionFilter::Show24Hours,
            filter_weekends: false,
            day_session: SessionHours::NOT_SET,
            night_session: SessionHours::NOT_SET,
            daily_bars_use: DailyBarsUse::ExchangeTime,
            first_day_of_week: Weekday::Monday,
            market_utc_offset_minutes,
            daily_charts_read: DailyChartsRead::DailyFileWhenPresent,
            bar_time_shows: BarTimeShows::Start,
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        validate_market_utc_offset(self.market_utc_offset_minutes)?;
        validate_session("Day", self.day_session)?;
        validate_session("Night", self.night_session)?;
        let day = self.day_session;
        let night = self.night_session;
        if day.is_set() && day.end_minute != 0 && day.end_minute < day.start_minute {
            return Err("The day session cannot cross midnight.".to_string());
        }
        if day.is_set() && night.is_set() && sessions_overlap(day, night) {
            return Err("The day session and the night session overlap.".to_string());
        }
        let (needs_day, needs_night) = match self.filtering {
            SessionFilter::Show24Hours => (false, false),
            SessionFilter::DaySessionOnly => (true, false),
            SessionFilter::NightSessionOnly => (false, true),
            SessionFilter::DayAndNightSessions => (true, true),
        };
        if needs_day && !day.is_set() {
            return Err("This Filtering choice needs a day session.".to_string());
        }
        if needs_night && !night.is_set() {
            return Err("This Filtering choice needs a night session.".to_string());
        }
        if self.daily_bars_use == DailyBarsUse::SessionTimes && !(day.is_set() && night.is_set()) {
            return Err(
                "Daily bars by session times need a day session and a night session.".to_string(),
            );
        }
        Ok(())
    }
}

fn validate_session(label: &str, session: SessionHours) -> Result<(), String> {
    if session.start_minute >= MINUTES_PER_DAY || session.end_minute >= MINUTES_PER_DAY {
        return Err(format!(
            "{label} session times must lie between 00:00 and 23:59."
        ));
    }
    if session.start_minute == session.end_minute && session.start_minute != 0 {
        return Err(format!(
            "{label} session starts and ends at the same time; use 00:00 to 00:00 for no session."
        ));
    }
    Ok(())
}

/// The minutes after `start` at which a session ends: 1 to 1,440.
fn session_length_minutes(session: SessionHours) -> i64 {
    let length = (i64::from(session.end_minute) - i64::from(session.start_minute))
        .rem_euclid(i64::from(MINUTES_PER_DAY));
    if length == 0 {
        i64::from(MINUTES_PER_DAY)
    } else {
        length
    }
}

fn sessions_overlap(a: SessionHours, b: SessionHours) -> bool {
    let day = i64::from(MINUTES_PER_DAY);
    let b_after_a = (i64::from(b.start_minute) - i64::from(a.start_minute)).rem_euclid(day);
    let a_after_b = (i64::from(a.start_minute) - i64::from(b.start_minute)).rem_euclid(day);
    b_after_a < session_length_minutes(a) || a_after_b < session_length_minutes(b)
}

pub fn validate_market_utc_offset(minutes: i16) -> Result<(), String> {
    if !(MIN_UTC_OFFSET_MINUTES..=MAX_UTC_OFFSET_MINUTES).contains(&minutes)
        || minutes % UTC_OFFSET_STEP_MINUTES != 0
    {
        return Err(format!(
            "Invalid market time zone offset of {minutes} minutes; expected -12:00 to +14:00 in steps of 15 minutes."
        ));
    }
    Ok(())
}

/// The PC's offset is whatever the operating system reports, so any whole
/// minute inside the range is accepted.
fn validate_pc_utc_offset(minutes: i16) -> Result<(), String> {
    if !(MIN_UTC_OFFSET_MINUTES..=MAX_UTC_OFFSET_MINUTES).contains(&minutes) {
        return Err(format!(
            "Invalid PC time zone offset of {minutes} minutes; expected -12:00 to +14:00."
        ));
    }
    Ok(())
}

/// Reads a market time zone as stored: `+05:30`, `-05:00`, `+00:00`.
pub fn parse_utc_offset(text: &str) -> Result<i16, String> {
    let invalid = || format!("Invalid time zone offset {text:?}; expected a form such as +05:30.");
    let bytes = text.as_bytes();
    if bytes.len() != 6 || bytes[3] != b':' {
        return Err(invalid());
    }
    let sign = match bytes[0] {
        b'+' => 1,
        b'-' => -1,
        _ => return Err(invalid()),
    };
    let digit = |index: usize| -> Result<i16, String> {
        if bytes[index].is_ascii_digit() {
            Ok(i16::from(bytes[index] - b'0'))
        } else {
            Err(invalid())
        }
    };
    let hours = digit(1)? * 10 + digit(2)?;
    let minutes = digit(4)? * 10 + digit(5)?;
    if minutes >= 60 || (sign < 0 && hours == 0 && minutes == 0) {
        return Err(invalid());
    }
    let offset = sign * (hours * 60 + minutes);
    validate_market_utc_offset(offset).map_err(|_| invalid())?;
    Ok(offset)
}

pub fn format_utc_offset(minutes: i16) -> String {
    let sign = if minutes < 0 { '-' } else { '+' };
    let absolute = minutes.unsigned_abs();
    format!("{sign}{:02}:{:02}", absolute / 60, absolute % 60)
}

/// Reads a session time as typed: `09:15`, `00:00`, `23:59`.
pub fn parse_session_minute(text: &str) -> Result<u16, String> {
    let invalid = || format!("Invalid session time {text:?}; expected HH:MM.");
    let bytes = text.as_bytes();
    if bytes.len() != 5 || bytes[2] != b':' {
        return Err(invalid());
    }
    let digit = |index: usize| -> Result<u16, String> {
        if bytes[index].is_ascii_digit() {
            Ok(u16::from(bytes[index] - b'0'))
        } else {
            Err(invalid())
        }
    };
    let hours = digit(0)? * 10 + digit(1)?;
    let minutes = digit(3)? * 10 + digit(4)?;
    if hours >= 24 || minutes >= 60 {
        return Err(invalid());
    }
    Ok(hours * 60 + minutes)
}

pub fn format_session_minute(minute: u16) -> String {
    format!("{:02}:{:02}", minute / 60, minute % 60)
}

/// Which clock an intraday chart shows. This is a view setting of the app,
/// not of a database (design section 5.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChartClock {
    PcLocal,
    Market,
    Utc,
    Offset(i16),
}

/// The offset from UTC, in minutes, that a chart clock shows times in.
pub fn chart_clock_offset_minutes(
    clock: ChartClock,
    market_utc_offset_minutes: i16,
    pc_utc_offset_minutes: i16,
) -> Result<i16, String> {
    match clock {
        ChartClock::PcLocal => {
            validate_pc_utc_offset(pc_utc_offset_minutes)?;
            Ok(pc_utc_offset_minutes)
        }
        ChartClock::Market => {
            validate_market_utc_offset(market_utc_offset_minutes)?;
            Ok(market_utc_offset_minutes)
        }
        ChartClock::Utc => Ok(0),
        ChartClock::Offset(minutes) => {
            validate_market_utc_offset(minutes)?;
            Ok(minutes)
        }
    }
}

// ---------------------------------------------------------------------------
// Days, filtering and bar boundaries (design sections 5.3 and 6.2)
// ---------------------------------------------------------------------------

fn offset_us(minutes: i16) -> i64 {
    i64::from(minutes) * MICROS_PER_MINUTE
}

/// Microseconds after midnight on a clock `offset_minutes` ahead of UTC.
fn time_of_day_us(offset_minutes: i16, time_us: i64) -> i64 {
    (time_us + offset_us(offset_minutes)).rem_euclid(MICROS_PER_DAY)
}

/// The day, counted from 1 January 1970, on a clock `offset_minutes` ahead of UTC.
fn local_day_number(offset_minutes: i16, time_us: i64) -> i64 {
    (time_us + offset_us(offset_minutes)).div_euclid(MICROS_PER_DAY)
}

fn check_inputs(
    settings: &IntradaySettings,
    pc_utc_offset_minutes: i16,
    time_us: i64,
) -> Result<(), String> {
    settings.validate()?;
    validate_pc_utc_offset(pc_utc_offset_minutes)?;
    utc_day_number(time_us)?;
    Ok(())
}

/// One day of a daily bar built from intraday data.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TradingDay {
    /// Inclusive, UTC microseconds.
    pub start_us: i64,
    /// Exclusive, UTC microseconds. Always 24 hours after the start.
    pub end_us: i64,
    /// The date the day is known by, counted from 1 January 1970.
    pub day_number: i64,
    pub year: i64,
    pub month: i64,
    pub day: i64,
}

/// The day a time belongs to, following "Daily bars use".
///
/// With session times the day begins at the start of the night session and is
/// known by the date on which its day session ends. `pc_utc_offset_minutes` is
/// used only by "local time"; the caller passes the PC's offset in force.
pub fn trading_day(
    settings: &IntradaySettings,
    pc_utc_offset_minutes: i16,
    time_us: i64,
) -> Result<TradingDay, String> {
    check_inputs(settings, pc_utc_offset_minutes, time_us)?;
    let clock_us = offset_us(match settings.daily_bars_use {
        DailyBarsUse::LocalTime => pc_utc_offset_minutes,
        DailyBarsUse::ExchangeTime | DailyBarsUse::SessionTimes => {
            settings.market_utc_offset_minutes
        }
    });
    let day_start_us = match settings.daily_bars_use {
        DailyBarsUse::SessionTimes => {
            i64::from(settings.night_session.start_minute) * MICROS_PER_MINUTE
        }
        DailyBarsUse::ExchangeTime | DailyBarsUse::LocalTime => 0,
    };
    let day_index = (time_us + clock_us - day_start_us).div_euclid(MICROS_PER_DAY);
    let start_on_clock_us = day_index * MICROS_PER_DAY + day_start_us;
    let day_number = match settings.daily_bars_use {
        DailyBarsUse::SessionTimes => {
            let day_session_end_us = i64::from(settings.day_session.end_minute) * MICROS_PER_MINUTE;
            let mut to_end_us = (day_session_end_us - day_start_us).rem_euclid(MICROS_PER_DAY);
            if to_end_us == 0 {
                to_end_us = MICROS_PER_DAY;
            }
            (start_on_clock_us + to_end_us - 1).div_euclid(MICROS_PER_DAY)
        }
        DailyBarsUse::ExchangeTime | DailyBarsUse::LocalTime => day_index,
    };
    let (year, month, day) = civil_from_days(day_number);
    let start_us = start_on_clock_us - clock_us;
    Ok(TradingDay {
        start_us,
        end_us: start_us + MICROS_PER_DAY,
        day_number,
        year,
        month,
        day,
    })
}

/// Whether a chart shows a record at this time, following Filtering and
/// Filter weekends. Storage is never filtered: this only decides the view.
pub fn is_visible(settings: &IntradaySettings, time_us: i64) -> Result<bool, String> {
    check_inputs(settings, 0, time_us)?;
    let market = settings.market_utc_offset_minutes;
    if settings.filter_weekends {
        let weekday = Weekday::of_day_number(local_day_number(market, time_us));
        if weekday == Weekday::Saturday || weekday == Weekday::Sunday {
            return Ok(false);
        }
    }
    let time_of_day = time_of_day_us(market, time_us);
    let in_day = settings.day_session.contains(time_of_day);
    let in_night = settings.night_session.contains(time_of_day);
    Ok(match settings.filtering {
        SessionFilter::Show24Hours => true,
        SessionFilter::DaySessionOnly => in_day,
        SessionFilter::NightSessionOnly => in_night,
        SessionFilter::DayAndNightSessions => in_day || in_night,
    })
}

/// The segment `[start, end)` of the day that holds a time. A day is cut at
/// its start and at the start and end of each session that is set. With no
/// session set the segment is the whole day.
pub fn segment_bounds_us(
    settings: &IntradaySettings,
    pc_utc_offset_minutes: i16,
    time_us: i64,
) -> Result<(i64, i64), String> {
    let day = trading_day(settings, pc_utc_offset_minutes, time_us)?;
    let day_start_time_of_day = time_of_day_us(settings.market_utc_offset_minutes, day.start_us);
    let mut start_us = day.start_us;
    let mut end_us = day.end_us;
    for session in [settings.day_session, settings.night_session] {
        if !session.is_set() {
            continue;
        }
        for minute in [session.start_minute, session.end_minute] {
            let cut_us = day.start_us
                + (i64::from(minute) * MICROS_PER_MINUTE - day_start_time_of_day)
                    .rem_euclid(MICROS_PER_DAY);
            if cut_us <= time_us {
                start_us = start_us.max(cut_us);
            } else {
                end_us = end_us.min(cut_us);
            }
        }
    }
    Ok((start_us, end_us))
}

/// The bar `[start, end)` that holds a time, for a second, minute or hour
/// time frame. A bar is anchored at the start of its segment and never
/// crosses into the next one, so the last bar of a segment can be shorter.
pub fn intraday_bar_bounds_us(
    settings: &IntradaySettings,
    pc_utc_offset_minutes: i16,
    time_frame: TimeFrame,
    time_us: i64,
) -> Result<(i64, i64), String> {
    let seconds = time_frame.fixed_seconds().ok_or_else(|| {
        format!(
            "Time frame {} has no fixed bar length.",
            time_frame.to_text()
        )
    })?;
    let length_us = i64::from(seconds) * MICROS_PER_SECOND;
    let (segment_start_us, segment_end_us) =
        segment_bounds_us(settings, pc_utc_offset_minutes, time_us)?;
    let start_us = segment_start_us + (time_us - segment_start_us) / length_us * length_us;
    Ok((start_us, (start_us + length_us).min(segment_end_us)))
}

/// The time a bar is labelled with, following "Bar time shows".
pub fn bar_display_time_us(settings: &IntradaySettings, start_us: i64, end_us: i64) -> i64 {
    match settings.bar_time_shows {
        BarTimeShows::Start => start_us,
        BarTimeShows::End => end_us,
    }
}

/// The first day of the week that holds `day_number`, following "First day of
/// week". Days are counted from 1 January 1970.
pub fn week_start_day_number(first_day_of_week: Weekday, day_number: i64) -> i64 {
    let back =
        (Weekday::of_day_number(day_number).index() - first_day_of_week.index()).rem_euclid(7);
    day_number - back
}

#[cfg(test)]
mod tests {
    use super::super::intraday_format::days_from_civil;
    use super::*;

    const SHARED_VECTORS: &str = include_str!("intraday_time_vectors.txt");

    fn frame(text: &str) -> TimeFrame {
        TimeFrame::parse(text).unwrap()
    }

    /// Reads `YYYY-MM-DDTHH:MM:SS[.ffffff]+HH:MM` into UTC microseconds.
    fn time(text: &str) -> i64 {
        let (date, rest) = text.split_once('T').expect("a time needs a T");
        let (clock, offset) = rest.split_at(rest.len() - 6);
        let date: Vec<i64> = date.split('-').map(|part| part.parse().unwrap()).collect();
        assert_eq!(date.len(), 3, "bad date in {text}");
        let (clock, fraction) = clock.split_once('.').unwrap_or((clock, ""));
        let clock: Vec<i64> = clock.split(':').map(|part| part.parse().unwrap()).collect();
        assert_eq!(clock.len(), 3, "bad clock in {text}");
        assert!(fraction.len() <= 6, "bad fraction in {text}");
        let micros: i64 = format!("{fraction:0<6}").parse().unwrap();
        let sign = match &offset[..1] {
            "+" => 1,
            "-" => -1,
            _ => panic!("bad offset in {text}"),
        };
        let offset_minutes = sign
            * (offset[1..3].parse::<i64>().unwrap() * 60 + offset[4..6].parse::<i64>().unwrap());
        days_from_civil(date[0], date[1], date[2]) * MICROS_PER_DAY
            + (clock[0] * 3_600 + clock[1] * 60 + clock[2]) * MICROS_PER_SECOND
            + micros
            - offset_minutes * MICROS_PER_MINUTE
    }

    fn session(text: &str) -> Result<SessionHours, String> {
        if text == "-" {
            return Ok(SessionHours::NOT_SET);
        }
        let (start, end) = text.split_once('-').ok_or("bad session")?;
        Ok(SessionHours {
            start_minute: parse_session_minute(start)?,
            end_minute: parse_session_minute(end)?,
        })
    }

    /// Reads the fields of a `SET` or `SETBAD` line after its name.
    fn settings_from_fields(fields: &[&str]) -> Result<IntradaySettings, String> {
        assert_eq!(
            fields.len(),
            7,
            "a settings line has 7 fields after its name"
        );
        let settings = IntradaySettings {
            filtering: match fields[0] {
                "24h" => SessionFilter::Show24Hours,
                "day" => SessionFilter::DaySessionOnly,
                "night" => SessionFilter::NightSessionOnly,
                "day+night" => SessionFilter::DayAndNightSessions,
                other => panic!("unknown filtering {other}"),
            },
            filter_weekends: match fields[1] {
                "on" => true,
                "off" => false,
                other => panic!("unknown weekend choice {other}"),
            },
            day_session: session(fields[2])?,
            night_session: session(fields[3])?,
            daily_bars_use: match fields[4] {
                "exchange" => DailyBarsUse::ExchangeTime,
                "local" => DailyBarsUse::LocalTime,
                "sessions" => DailyBarsUse::SessionTimes,
                other => panic!("unknown daily choice {other}"),
            },
            first_day_of_week: match fields[5] {
                "mon" => Weekday::Monday,
                "tue" => Weekday::Tuesday,
                "wed" => Weekday::Wednesday,
                "thu" => Weekday::Thursday,
                "fri" => Weekday::Friday,
                "sat" => Weekday::Saturday,
                "sun" => Weekday::Sunday,
                other => panic!("unknown weekday {other}"),
            },
            market_utc_offset_minutes: parse_utc_offset(fields[6])?,
            daily_charts_read: DailyChartsRead::DailyFileWhenPresent,
            bar_time_shows: BarTimeShows::Start,
        };
        settings.validate()?;
        Ok(settings)
    }

    fn pc_offset(text: &str) -> i16 {
        parse_utc_offset(text).unwrap()
    }

    #[test]
    fn shared_vectors_hold() {
        let mut named: Vec<(String, IntradaySettings)> = Vec::new();
        let mut counts = [0usize; 7];
        for (index, raw) in SHARED_VECTORS.lines().enumerate() {
            let line = raw.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let at = format!("line {}: {line}", index + 1);
            let (kind, rest) = line.split_once(' ').unwrap_or((line, ""));
            let fields: Vec<&str> = rest.split('|').map(str::trim).collect();
            let lookup = |name: &str| -> IntradaySettings {
                named
                    .iter()
                    .find(|(known, _)| known == name)
                    .unwrap_or_else(|| panic!("unknown settings in {at}"))
                    .1
            };
            match kind {
                "SET" => {
                    let settings = settings_from_fields(&fields[1..])
                        .unwrap_or_else(|error| panic!("{at}: {error}"));
                    named.push((fields[0].to_string(), settings));
                    counts[0] += 1;
                }
                "SETBAD" => {
                    assert!(settings_from_fields(&fields[1..]).is_err(), "{at}");
                    counts[1] += 1;
                }
                "TF" => {
                    assert_eq!(fields.len(), 5, "{at}");
                    let parsed =
                        TimeFrame::parse(fields[0]).unwrap_or_else(|e| panic!("{at}: {e}"));
                    let (count, unit) = fields[1].split_once(' ').unwrap();
                    assert_eq!(parsed.count().to_string(), count, "{at}");
                    assert_eq!(parsed.unit().name(), unit, "{at}");
                    assert_eq!(parsed.to_text(), fields[2], "{at}");
                    assert_eq!(parsed.normalized().to_text(), fields[3], "{at}");
                    let letter = parsed
                        .normalized()
                        .legacy_letter()
                        .map_or("-".to_string(), |letter| letter.to_string());
                    assert_eq!(letter, fields[4], "{at}");
                    assert_eq!(TimeFrame::parse(&parsed.to_text()), Ok(parsed), "{at}");
                    counts[2] += 1;
                }
                "TFERR" => {
                    assert!(TimeFrame::parse(rest.trim()).is_err(), "{at}");
                    counts[3] += 1;
                }
                "DAY" => {
                    assert_eq!(fields.len(), 6, "{at}");
                    let day =
                        trading_day(&lookup(fields[0]), pc_offset(fields[1]), time(fields[2]))
                            .unwrap_or_else(|e| panic!("{at}: {e}"));
                    assert_eq!(day.start_us, time(fields[3]), "{at}");
                    assert_eq!(day.end_us, time(fields[4]), "{at}");
                    let label = format!("{:04}-{:02}-{:02}", day.year, day.month, day.day);
                    assert_eq!(label, fields[5], "{at}");
                    counts[4] += 1;
                }
                "VIS" => {
                    assert_eq!(fields.len(), 3, "{at}");
                    let shown = is_visible(&lookup(fields[0]), time(fields[1])).unwrap();
                    let expected = match fields[2] {
                        "shown" => true,
                        "hidden" => false,
                        other => panic!("{at}: unknown {other}"),
                    };
                    assert_eq!(shown, expected, "{at}");
                    counts[5] += 1;
                }
                "BAR" => {
                    assert_eq!(fields.len(), 6, "{at}");
                    let bounds = intraday_bar_bounds_us(
                        &lookup(fields[0]),
                        pc_offset(fields[1]),
                        frame(fields[2]),
                        time(fields[3]),
                    )
                    .unwrap_or_else(|e| panic!("{at}: {e}"));
                    assert_eq!(bounds, (time(fields[4]), time(fields[5])), "{at}");
                    counts[6] += 1;
                }
                other => panic!("{at}: unknown kind {other}"),
            }
        }
        // The file must not shrink unnoticed; the renderer test holds the same counts.
        assert_eq!(counts, [12, 17, 34, 38, 16, 50, 51], "vector counts");
    }

    #[test]
    fn time_frame_limits_match_the_design() {
        let limits = [
            (TimeFrameUnit::Tick, 10_000),
            (TimeFrameUnit::Second, 3_599),
            (TimeFrameUnit::Minute, 1_439),
            (TimeFrameUnit::Hour, 23),
            (TimeFrameUnit::Day, 365),
            (TimeFrameUnit::Week, 52),
            (TimeFrameUnit::Month, 12),
            (TimeFrameUnit::Quarter, 1),
            (TimeFrameUnit::Year, 1),
            (TimeFrameUnit::Range, 10_000),
        ];
        assert_eq!(limits.len(), TimeFrameUnit::ALL.len());
        for (unit, max) in limits {
            assert_eq!(unit.max_count(), max);
            assert!(TimeFrame::new(0, unit).is_err());
            assert!(TimeFrame::new(1, unit).is_ok());
            assert!(TimeFrame::new(max, unit).is_ok());
            assert!(TimeFrame::new(max + 1, unit).is_err());
            assert_eq!(TimeFrameUnit::from_suffix(unit.suffix()), Some(unit));
        }
        assert_eq!(TimeFrameUnit::from_suffix('x'), None);
    }

    #[test]
    fn todays_five_letters_still_load() {
        for (letter, unit) in [
            ("D", TimeFrameUnit::Day),
            ("W", TimeFrameUnit::Week),
            ("M", TimeFrameUnit::Month),
            ("Q", TimeFrameUnit::Quarter),
            ("Y", TimeFrameUnit::Year),
        ] {
            let parsed = frame(letter);
            assert_eq!((parsed.count(), parsed.unit()), (1, unit));
            assert_eq!(parsed.legacy_letter().unwrap().to_string(), letter);
            assert_eq!(parsed.source(), BarSource::DailyFile);
            assert!(!parsed.is_intraday());
        }
        assert_eq!(frame("3D").legacy_letter(), None);
        assert_eq!(frame("1m").legacy_letter(), None);
    }

    #[test]
    fn time_frame_text_is_strict() {
        for text in [
            "", " ", "1m ", " 1m", "m", "1", "0D", "007m", "1µ", "1é", "१m", "1M1", "+1m",
        ] {
            assert!(TimeFrame::parse(text).is_err(), "{text:?} must be refused");
        }
    }

    #[test]
    fn sources_and_lengths_follow_the_unit() {
        assert_eq!(frame("100t").source(), BarSource::Ticks);
        assert_eq!(frame("30s").source(), BarSource::Ticks);
        assert_eq!(frame("10r").source(), BarSource::Ticks);
        assert_eq!(frame("7m").source(), BarSource::MinuteBars);
        assert_eq!(frame("2h").source(), BarSource::MinuteBars);
        assert_eq!(frame("2W").source(), BarSource::DailyFile);
        assert!(frame("1s").is_intraday());
        assert_eq!(frame("30s").fixed_seconds(), Some(30));
        assert_eq!(frame("7m").fixed_seconds(), Some(420));
        assert_eq!(frame("23h").fixed_seconds(), Some(82_800));
        for text in ["100t", "10r", "1D", "2W", "6M", "Q", "Y"] {
            assert_eq!(frame(text).fixed_seconds(), None);
        }
    }

    #[test]
    fn offsets_and_session_times_round_trip() {
        for (text, minutes) in [
            ("+00:00", 0),
            ("+05:30", 330),
            ("-05:00", -300),
            ("+05:45", 345),
            ("-12:00", -720),
            ("+14:00", 840),
            ("-00:15", -15),
        ] {
            assert_eq!(parse_utc_offset(text), Ok(minutes));
            assert_eq!(format_utc_offset(minutes), text);
        }
        for text in [
            "", "05:30", "+5:30", "+05.30", "+05:3", "+05:60", "+05:20", "-00:00", "+14:15",
            "-12:15", "+24:00", " +05:30", "+0a:00", "＋05:30",
        ] {
            assert!(parse_utc_offset(text).is_err(), "{text:?} must be refused");
        }
        for (text, minute) in [("00:00", 0), ("09:15", 555), ("23:59", 1_439)] {
            assert_eq!(parse_session_minute(text), Ok(minute));
            assert_eq!(format_session_minute(minute), text);
        }
        for text in [
            "", "9:15", "24:00", "09:60", "09-15", "0915", "09:15 ", "ab:cd",
        ] {
            assert!(
                parse_session_minute(text).is_err(),
                "{text:?} must be refused"
            );
        }
    }

    #[test]
    fn a_new_database_starts_neutral() {
        let settings = IntradaySettings::neutral(0);
        assert_eq!(settings.validate(), Ok(()));
        assert_eq!(settings.filtering, SessionFilter::Show24Hours);
        assert!(!settings.filter_weekends);
        assert!(!settings.day_session.is_set());
        assert!(!settings.night_session.is_set());
        assert_eq!(settings.daily_bars_use, DailyBarsUse::ExchangeTime);
        assert_eq!(settings.first_day_of_week, Weekday::Monday);
        assert_eq!(
            settings.daily_charts_read,
            DailyChartsRead::DailyFileWhenPresent
        );
        assert_eq!(settings.bar_time_shows, BarTimeShows::Start);
        // Every instant is shown, weekends included.
        for text in ["2026-10-03T12:00:00+00:00", "2026-10-04T23:59:59+00:00"] {
            assert_eq!(is_visible(&settings, time(text)), Ok(true));
        }
    }

    #[test]
    fn invalid_settings_are_refused_by_every_function() {
        let mut settings = IntradaySettings::neutral(0);
        settings.filtering = SessionFilter::DaySessionOnly;
        let at = time("2026-10-01T12:00:00+00:00");
        assert!(settings.validate().is_err());
        assert!(is_visible(&settings, at).is_err());
        assert!(trading_day(&settings, 0, at).is_err());
        assert!(segment_bounds_us(&settings, 0, at).is_err());
        assert!(intraday_bar_bounds_us(&settings, 0, frame("1m"), at).is_err());

        let mut settings = IntradaySettings::neutral(0);
        settings.day_session = SessionHours {
            start_minute: 600,
            end_minute: 600,
        };
        assert!(settings.validate().is_err());
        settings.day_session = SessionHours {
            start_minute: 600,
            end_minute: 1_440,
        };
        assert!(settings.validate().is_err());

        let neutral = IntradaySettings::neutral(0);
        assert!(IntradaySettings::neutral(20).validate().is_err());
        assert!(trading_day(&neutral, 900, at).is_err());
        assert!(trading_day(&neutral, 0, i64::MAX).is_err());
        assert!(is_visible(&neutral, i64::MIN).is_err());
        // Only second, minute and hour time frames have bar boundaries here.
        for text in ["100t", "10r", "1D", "2W", "Q"] {
            assert!(intraday_bar_bounds_us(&neutral, 0, frame(text), at).is_err());
        }
    }

    #[test]
    fn segments_follow_the_sessions_that_are_set() {
        let mut settings = IntradaySettings::neutral(330);
        let at = time("2026-10-01T12:00:00+05:30");
        assert_eq!(
            segment_bounds_us(&settings, 0, at),
            Ok((
                time("2026-10-01T00:00:00+05:30"),
                time("2026-10-02T00:00:00+05:30")
            ))
        );
        settings.day_session = session("09:15-15:30").unwrap();
        assert_eq!(
            segment_bounds_us(&settings, 0, at),
            Ok((
                time("2026-10-01T09:15:00+05:30"),
                time("2026-10-01T15:30:00+05:30")
            ))
        );
        // The Filtering choice hides rows; it does not move a boundary.
        settings.filtering = SessionFilter::DaySessionOnly;
        assert_eq!(
            segment_bounds_us(&settings, 0, time("2026-10-01T08:00:00+05:30")),
            Ok((
                time("2026-10-01T00:00:00+05:30"),
                time("2026-10-01T09:15:00+05:30")
            ))
        );
    }

    #[test]
    fn bar_time_shows_the_start_or_the_end() {
        let mut settings = IntradaySettings::neutral(0);
        assert_eq!(bar_display_time_us(&settings, 10, 70), 10);
        settings.bar_time_shows = BarTimeShows::End;
        assert_eq!(bar_display_time_us(&settings, 10, 70), 70);
    }

    #[test]
    fn weeks_start_on_the_chosen_day() {
        // 1 October 2026 is a Thursday.
        let thursday = days_from_civil(2026, 10, 1);
        assert_eq!(Weekday::of_day_number(thursday), Weekday::Thursday);
        assert_eq!(Weekday::of_day_number(0), Weekday::Thursday);
        assert_eq!(Weekday::of_day_number(-1), Weekday::Wednesday);
        assert_eq!(
            week_start_day_number(Weekday::Monday, thursday),
            thursday - 3
        );
        assert_eq!(
            week_start_day_number(Weekday::Sunday, thursday),
            thursday - 4
        );
        assert_eq!(week_start_day_number(Weekday::Thursday, thursday), thursday);
        assert_eq!(
            week_start_day_number(Weekday::Friday, thursday),
            thursday - 6
        );
        for first in Weekday::ALL {
            for day in -10..10 {
                let start = week_start_day_number(first, day);
                assert_eq!(Weekday::of_day_number(start), first);
                assert!(start <= day && day - start < 7);
            }
        }
    }

    #[test]
    fn the_chart_clock_picks_its_offset() {
        assert_eq!(
            chart_clock_offset_minutes(ChartClock::PcLocal, 330, -480),
            Ok(-480)
        );
        assert_eq!(
            chart_clock_offset_minutes(ChartClock::Market, 330, -480),
            Ok(330)
        );
        assert_eq!(
            chart_clock_offset_minutes(ChartClock::Utc, 330, -480),
            Ok(0)
        );
        assert_eq!(
            chart_clock_offset_minutes(ChartClock::Offset(-300), 330, -480),
            Ok(-300)
        );
        assert!(chart_clock_offset_minutes(ChartClock::Offset(20), 330, -480).is_err());
        assert!(chart_clock_offset_minutes(ChartClock::PcLocal, 330, 2_000).is_err());
    }
}
