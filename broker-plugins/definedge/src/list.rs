//! Definedge's public list of everything that can be traded, and which line of
//! it is which symbol of the app. **Never a similar one.**
//!
//! The list has no heading. Its columns are segment, token, symbol, trading
//! symbol, instrument, and ten more. Only shares and indices are read.

use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Cursor, Read};
use std::path::Path;

use eod_broker_kit::broker::BrokerSymbolV1;
use zip::ZipArchive;

use crate::time::{last_time_of_day, now, DAY_S};

/// Kept in the folder that the app gives this plugin.
const KEPT: &str = "symbols.csv";
/// A long weekend. The numbers of shares hardly change, but a list that is
/// older than this is not trusted.
const OLDEST: i64 = 4 * DAY_S;
const LONGEST_LIST: u64 = 256 * 1024 * 1024;

/// Shares, also those that are traded only for delivery and those of small
/// companies. The other series are bonds and the like.
const NSE_SHARES: [&str; 6] = ["EQ", "BE", "BZ", "SM", "ST", "SZ"];
const BSE_BONDS: [&str; 2] = ["F", "G"];

/// Indices whose names have other letters in the app. Each pair was checked by
/// hand. Add another one only after its closing prices were compared.
const INDEX_NAMES: [(&str, &str, &str); 5] = [
    ("NSE", "Nifty 50", "NIFTY"),
    ("NSE", "Nifty Bank", "BANKNIFTY"),
    ("NSE", "Nifty Fin Service", "FINNIFTY"),
    ("NSE", "NIFTY MID SELECT", "MIDCPNIFTY"),
    ("BSE", "SNSX50", "SENSEX50"),
];

#[derive(Debug)]
pub struct List {
    /// When it was loaded, in seconds since 1970.
    loaded: i64,
    /// The app's exchange and symbol, and Definedge's `NSE|2885`.
    names: HashMap<(String, String), Option<String>>,
}

impl List {
    pub fn find(&self, symbol: &BrokerSymbolV1) -> Option<&str> {
        self.names
            .get(&(symbol.exchange.clone(), symbol.symbol.clone()))?
            .as_deref()
    }

    /// Definedge makes a new list until 07:50 in the morning.
    pub fn is_new(&self) -> bool {
        (last_time_of_day(now(), 7, 50)..=now()).contains(&self.loaded)
    }

    pub fn is_usable(&self) -> bool {
        (now() - OLDEST..=now()).contains(&self.loaded)
    }

    /// The list of an earlier start.
    pub fn kept(folder: &Path) -> Option<Self> {
        let text = fs::read_to_string(folder.join(KEPT)).ok()?;
        let (loaded, lines) = text.split_once('\n')?;
        Self::new(loaded.parse().ok()?, lines.lines().map(str::to_string)).ok()
    }

    /// Reads a list that was just loaded, and keeps what is needed of it.
    pub fn unpack(packed: &[u8], folder: &Path) -> Result<Self, String> {
        let lines = shares_and_indices(packed)
            .map_err(|_| "Definedge's list of symbols is damaged.".to_string())?;
        let loaded = now();
        let list = Self::new(loaded, lines.iter().cloned())?;
        // When it cannot be kept, it is loaded again the next time.
        let new = folder.join("symbols.new");
        if fs::write(&new, format!("{loaded}\n{}\n", lines.join("\n"))).is_ok() {
            let _ = fs::rename(&new, folder.join(KEPT));
        }
        Ok(list)
    }

    fn new(loaded: i64, lines: impl Iterator<Item = String>) -> Result<Self, String> {
        let mut names = HashMap::new();
        let mut has = [false; 4];
        for line in lines {
            let Some((kind, key, name)) = read(&line) else {
                continue;
            };
            has[kind] = true;
            names
                .entry(key)
                // Two that cannot be told apart: none of them is known.
                .and_modify(|other| *other = None)
                .or_insert(Some(name));
        }
        if has.contains(&false) {
            return Err("Definedge's list of symbols has another form than expected.".to_string());
        }
        Ok(Self { loaded, names })
    }
}

fn shares_and_indices(packed: &[u8]) -> Result<Vec<String>, Box<dyn std::error::Error>> {
    let mut archive = ZipArchive::new(Cursor::new(packed))?;
    let mut lines = Vec::new();
    for place in 0..archive.len() {
        let file = archive.by_index(place)?;
        if !file.name()?.to_ascii_lowercase().ends_with(".csv") {
            continue;
        }
        for line in BufReader::new(file.take(LONGEST_LIST)).split(b'\n') {
            // A company's name may have other letters. It is not needed.
            let line = line?;
            let line = String::from_utf8_lossy(&line);
            if read(&line).is_some() {
                let needed: Vec<_> = line.splitn(6, ',').take(5).collect();
                lines.push(needed.join(","));
            }
        }
    }
    Ok(lines)
}

/// The kind of a line (NSE share, BSE share, NSE index, BSE index), the app's
/// symbol, and Definedge's number of it.
fn read(line: &str) -> Option<(usize, (String, String), String)> {
    let mut columns = line.trim_end().split(',').map(str::trim);
    let (segment, token, symbol) = (columns.next()?, columns.next()?, columns.next()?);
    let series = columns.nth(1)?;
    if token.is_empty() || !token.bytes().all(|byte| byte.is_ascii_digit()) || symbol.is_empty() {
        return None;
    }
    let name = format!("{segment}|{token}");
    let (kind, exchange, symbol) = match (segment, series) {
        ("NSE", "IDX") => (2, "NSE_INDEX", index_name(segment, symbol)),
        ("BSE", "IDX") => (3, "BSE_INDEX", index_name(segment, symbol)),
        ("NSE", _) if NSE_SHARES.contains(&series) => (0, "NSE", symbol.to_string()),
        ("BSE", _) if !BSE_BONDS.contains(&series) => (1, "BSE", symbol.to_string()),
        _ => return None,
    };
    Some((kind, (exchange.to_string(), symbol), name))
}

/// The app writes the names of indices in capitals, without spaces.
fn index_name(exchange: &str, name: &str) -> String {
    let known = INDEX_NAMES
        .iter()
        .find(|(where_, theirs, _)| *where_ == exchange && *theirs == name);
    match known {
        Some((_, _, ours)) => ours.to_string(),
        None => {
            let letters = name.chars().filter(char::is_ascii_alphanumeric);
            letters.map(|letter| letter.to_ascii_uppercase()).collect()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{List, KEPT, OLDEST};
    use crate::time::now;
    use eod_broker_kit::broker::BrokerSymbolV1;

    const LINES: &str = "NSE,2885,RELIANCE,RELIANCE-EQ,EQ
BSE,500325,RELIANCE,RELIANCE,A
NSE,2031,M&M,M&M-EQ,EQ
NSE,9,NEWNAME,NEWNAME-BE,BE
NSE,7,651GS2030,651GS2030-GS,GS
BSE,8,BOND,BOND,F
NSE,26000,Nifty 50,Nifty 50,IDX
NSE,26008,Nifty IT,Nifty IT,IDX
NSE,26062,NIFTY SMLCAP 250,NIFTY SMLCAP 250,IDX
BSE,1,SENSEX,SENSEX,IDX
BSE,47,SNSX50,SNSX50,IDX
NSE,20,TWICE,TWICE-EQ,EQ
NSE,21,TWICE,TWICE-BE,BE
NFO,30,RELIANCE,RELIANCE28JAN27F,FUTSTK
NSE,x,WRONG,WRONG-EQ,EQ
NSE,31";

    fn list(lines: &str) -> Result<List, String> {
        List::new(now(), lines.lines().map(str::to_string))
    }

    #[test]
    fn only_the_very_symbol_is_known() {
        let list = list(LINES).unwrap();
        for (exchange, symbol, name) in [
            ("NSE", "RELIANCE", Some("NSE|2885")),
            ("BSE", "RELIANCE", Some("BSE|500325")),
            ("NSE", "M&M", Some("NSE|2031")),
            ("NSE", "NEWNAME", Some("NSE|9")),
            ("NSE_INDEX", "NIFTY", Some("NSE|26000")),
            ("NSE_INDEX", "NIFTYIT", Some("NSE|26008")),
            ("BSE_INDEX", "SENSEX", Some("BSE|1")),
            ("BSE_INDEX", "SENSEX50", Some("BSE|47")),
            ("NSE", "OLDNAME", None),
            ("NSE", "reliance", None),
            ("NSE", "NIFTY", None),
            ("NSE_INDEX", "RELIANCE", None),
            ("NSE_INDEX", "NIFTY50", None),
            // Looks like it, and nobody has compared the two.
            ("NSE_INDEX", "NIFTYSMALLCAP250", None),
            ("NSE", "651GS2030", None),
            ("BSE", "BOND", None),
            ("NSE", "TWICE", None),
            ("NSE", "WRONG", None),
            ("NFO", "RELIANCE", None),
        ] {
            let asked = BrokerSymbolV1 {
                exchange: exchange.to_string(),
                symbol: symbol.to_string(),
            };
            assert_eq!(list.find(&asked), name, "{exchange}:{symbol}");
        }
    }

    #[test]
    fn a_list_of_another_form_is_refused() {
        assert!(list("").is_err());
        assert!(list("<html>,1,2,3,4").is_err());
        // A part of the list is no list.
        assert!(list("NSE,2885,RELIANCE,RELIANCE-EQ,EQ").is_err());
        let folder = tempfile::TempDir::new().unwrap();
        assert!(List::unpack(b"no archive", folder.path()).is_err());
        assert!(List::kept(folder.path()).is_none());
    }

    #[test]
    fn a_kept_list_gets_old() {
        let folder = tempfile::TempDir::new().unwrap();
        let kept = |loaded: i64| {
            std::fs::write(folder.path().join(KEPT), format!("{loaded}\n{LINES}\n")).unwrap();
            List::kept(folder.path()).unwrap()
        };
        let list = kept(now());
        assert!(list.is_new() && list.is_usable());
        let list = kept(now() - 2 * 86_400);
        assert!(!list.is_new() && list.is_usable());
        let list = kept(now() - OLDEST - 60);
        assert!(!list.is_new() && !list.is_usable());
        // The clock of the PC was wrong.
        let list = kept(now() + 86_400);
        assert!(!list.is_new() && !list.is_usable());
    }
}
