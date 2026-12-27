//! 1-minute bars of the past. An answer has one line for each bar, without a
//! heading: time, open, high, low, close, volume.

use std::collections::BTreeMap;
use std::time::Instant;

use eod_broker_kit::broker::{price_from_text, BrokerBarV1};

use crate::time::{minute_text, now, read_minute, DAY_S, SECOND_US};
use crate::web::{Problem, Web};

/// Definedge has about 150 days and refuses a period that begins earlier.
const OLDEST: i64 = 149 * DAY_S;
/// So that one answer stays small enough. About 22,000 bars.
const AT_ONCE: i64 = 60 * DAY_S;

/// The bars from `from_us` on and before `to_us`. `place` is Definedge's name
/// of the symbol, such as `NSE|2885`.
pub fn load(
    web: &mut Web,
    address: &str,
    session_key: &str,
    place: &str,
    is_index: bool,
    (from_us, to_us): (i64, i64),
    until: Instant,
) -> Result<Vec<BrokerBarV1>, Problem> {
    let mut bars = BTreeMap::new();
    let mut from = from_us.div_euclid(SECOND_US).max(now() - OLDEST);
    // There, the end belongs to the period. In the app it does not.
    let to = (to_us - 1).div_euclid(SECOND_US).min(now());
    let path = place.replace('|', "/");
    while from <= to {
        let end = to.min(from + AT_ONCE);
        let address = format!(
            "{address}{path}/minute/{}/{}",
            minute_text(from),
            minute_text(end)
        );
        let answer = web.ask(&address, session_key, until)?;
        let text = String::from_utf8_lossy(&answer.body);
        read(&text, is_index, &mut bars)?;
        from = end + 60;
    }
    let within = |bar: &BrokerBarV1| (from_us..to_us).contains(&bar.time_us);
    Ok(bars.into_values().filter(within).collect())
}

fn read(text: &str, is_index: bool, bars: &mut BTreeMap<i64, BrokerBarV1>) -> Result<(), Problem> {
    let mut lines = text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .peekable();
    let empty = lines.peek().is_none();
    let mut found = false;
    for bar in lines.filter_map(|line| read_bar(line, is_index)) {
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
fn read_bar(line: &str, is_index: bool) -> Option<BrokerBarV1> {
    let columns: Vec<_> = line.split(',').map(str::trim).collect();
    let [time, open, high, low, close, volume, ..] = columns[..] else {
        return None;
    };
    let value = price_from_text;
    let (first, last) = (value(open)?, value(close)?);
    if value(low)? > first.min(last) || value(high)? < first.max(last) {
        return None;
    }
    Some(BrokerBarV1 {
        time_us: read_minute(time)? * SECOND_US,
        open: open.to_string(),
        high: high.to_string(),
        low: low.to_string(),
        close: close.to_string(),
        volume: if is_index { None } else { whole(volume) },
    })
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
    use super::{read, read_bar, whole};
    use std::collections::BTreeMap;

    #[test]
    fn a_line_becomes_a_bar() {
        let bar = read_bar("241220260915,1234.05,1236,1233.5,1235.15,900\r", false).unwrap();
        assert_eq!(bar.time_us, 1_798_083_900_000_000);
        assert_eq!((bar.open.as_str(), bar.volume), ("1234.05", Some(900)));
        assert_eq!(
            read_bar("241220260915,1,1,1,1,0", true).unwrap().volume,
            None
        );
        for wrong in [
            "241220260915,10.5,10.6,10.25,10.75,1",
            "241220260915,10.5,11,10.6,10.75,1",
            "241220260915,0,11,0,10.75,1",
            "24-12-2026,10.5,11,10.25,10.75,1",
            "241220260915,10.5,11,10.25,10.75",
        ] {
            assert_eq!(read_bar(wrong, false), None, "{wrong}");
        }
    }

    #[test]
    fn an_answer_of_another_form_is_said() {
        let mut bars = BTreeMap::new();
        assert!(read("", false, &mut bars).is_ok());
        assert!(read("\n", false, &mut bars).is_ok());
        assert!(read("No data\n", false, &mut bars).is_err());
        // One wrong line does not lose the others.
        let text = "241220260915,1,1,1,1,1\nwrong\n";
        assert!(read(text, false, &mut bars).is_ok());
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
