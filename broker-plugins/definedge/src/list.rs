//! Definedge's public list of everything that can be traded, and which line of
//! it is which symbol of the app. **Never a similar one.**
//!
//! The list has no heading. Its columns are segment, token, symbol, trading
//! symbol, instrument, expiry, tick size in paise, lot size, option type,
//! strike, decimals, multiplier, ISIN, price multiplier and company. Only
//! shares and indices are read.

use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Cursor, Read};
use std::path::Path;

use eod_broker_kit::broker::{BrokerListedV1, BrokerSymbolKindV1, BrokerSymbolV1};
use eod_broker_kit::price_text;
use zip::ZipArchive;

use crate::time::{last_time_of_day, now, DAY_S};

/// Kept in the folder that the app gives this plugin.
const KEPT: &str = "symbols.csv";
/// Written before the time. Another form is loaded again.
const FORM: &str = "2 ";
const COLUMNS: usize = 15;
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
    /// The code of each is Definedge's `NSE|2885`.
    symbols: Vec<BrokerListedV1>,
    /// The app's exchange and symbol, and the place in `symbols`. `None` for
    /// two that cannot be told apart.
    names: HashMap<(String, String), Option<usize>>,
    codes: HashMap<String, usize>,
}

impl List {
    /// With a code, the code alone counts.
    pub fn find(&self, symbol: &BrokerSymbolV1) -> Option<&BrokerListedV1> {
        let place = match &symbol.code {
            Some(code) => *self.codes.get(code)?,
            None => {
                let name = (symbol.exchange.clone(), symbol.symbol.clone());
                (*self.names.get(&name)?)?
            }
        };
        self.symbols.get(place)
    }

    /// Without those that cannot be told apart by their names.
    pub fn of_kinds(&self, kinds: &[BrokerSymbolKindV1]) -> Vec<BrokerListedV1> {
        let mut places: Vec<_> = self.names.values().copied().flatten().collect();
        places.sort_unstable();
        let symbols = places.into_iter().map(|place| &self.symbols[place]);
        let wanted = symbols.filter(|one| kinds.contains(&one.kind));
        wanted.cloned().collect()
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
        let loaded = loaded.strip_prefix(FORM)?.parse().ok()?;
        Self::new(loaded, lines.lines().map(str::to_string)).ok()
    }

    /// Reads a list that was just loaded, and keeps what is needed of it.
    pub fn unpack(packed: &[u8], folder: &Path) -> Result<Self, String> {
        let lines = shares_and_indices(packed)
            .map_err(|_| "Definedge's list of symbols is damaged.".to_string())?;
        let loaded = now();
        let list = Self::new(loaded, lines.iter().cloned())?;
        // When it cannot be kept, it is loaded again the next time.
        let new = folder.join("symbols.new");
        if fs::write(&new, format!("{FORM}{loaded}\n{}\n", lines.join("\n"))).is_ok() {
            let _ = fs::rename(&new, folder.join(KEPT));
        }
        Ok(list)
    }

    fn new(loaded: i64, lines: impl Iterator<Item = String>) -> Result<Self, String> {
        let (mut symbols, mut names) = (Vec::new(), HashMap::new());
        let mut codes = HashMap::new();
        let mut has = [false; 4];
        for one in lines.filter_map(|line| read(&line)) {
            has[match (one.exchange.as_str(), one.kind) {
                ("NSE", _) => 0,
                ("BSE", _) => 1,
                ("NSE_INDEX", _) => 2,
                _ => 3,
            }] = true;
            let place = symbols.len();
            names
                .entry((one.exchange.clone(), one.symbol.clone()))
                .and_modify(|other| *other = None)
                .or_insert(Some(place));
            codes.insert(one.code.clone(), place);
            symbols.push(one);
        }
        if has.contains(&false) {
            return Err("Definedge's list of symbols has another form than expected.".to_string());
        }
        Ok(Self {
            loaded,
            symbols,
            names,
            codes,
        })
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
                lines.push(line.trim_end().to_string());
            }
        }
    }
    Ok(lines)
}

/// `None` for a line that is no share and no index.
fn read(line: &str) -> Option<BrokerListedV1> {
    // The company at the end may have a comma in its name.
    let columns: Vec<_> = line
        .trim_end()
        .splitn(COLUMNS, ',')
        .map(str::trim)
        .collect();
    let [segment, token, symbol, trading, series, _, paise, lot, _, _, _, _, isin, _, company] =
        columns[..]
    else {
        return None;
    };
    if token.is_empty() || !token.bytes().all(|byte| byte.is_ascii_digit()) || symbol.is_empty() {
        return None;
    }
    let (kind, exchange, symbol) = match (segment, series) {
        ("NSE" | "BSE", "IDX") => (
            BrokerSymbolKindV1::Index,
            format!("{segment}_INDEX"),
            index_name(segment, symbol),
        ),
        ("NSE", _) if NSE_SHARES.contains(&series) => {
            (BrokerSymbolKindV1::Share, segment.into(), symbol.into())
        }
        ("BSE", _) if !BSE_BONDS.contains(&series) => {
            (BrokerSymbolKindV1::Share, segment.into(), symbol.into())
        }
        _ => return None,
    };
    let text = |text: &str| (!text.is_empty()).then(|| text.to_string());
    let number = |text: &str| text.parse::<u64>().ok().filter(|number| *number > 0);
    let is_share = kind == BrokerSymbolKindV1::Share;
    let one = BrokerListedV1 {
        code: format!("{segment}|{token}"),
        name: text(trading).unwrap_or_else(|| symbol.clone()),
        description: text(company),
        kind,
        exchange,
        symbol,
        expiry: None,
        strike: None,
        lot_size: number(lot).filter(|_| is_share),
        price_step: number(paise).map(|paise| price_text(paise, 2)),
        // Definedge writes other things there for a few.
        isin: text(isin).filter(|isin| isin.len() == 12 && isin.starts_with("IN")),
    };
    one.check().is_ok().then_some(one)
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
    use super::{List, FORM, KEPT, OLDEST};
    use crate::time::now;
    use eod_broker_kit::broker::{BrokerSymbolKindV1, BrokerSymbolV1};

    const LINES: &str = "NSE,2885,RELIANCE,RELIANCE-EQ,EQ,01011980,10,1,EQ,0,2,1,INE002A01018,1.000000,RELIANCE INDUSTRIES LTD
BSE,500325,RELIANCE,RELIANCE,A,01011980,5,1,A,0,2,1,INE002A01018,1.000000,RELIANCE, INDUSTRIES LTD.
NSE,2031,M&M,M&M-EQ,EQ,01011980,10,1,EQ,0,2,1,INE101A01026,1.000000,MAHINDRA & MAHINDRA LTD
NSE,9,NEWNAME,NEWNAME-BE,BE,01011980,5,1,BE,0,2,1,-,1.000000,
NSE,7,651GS2030,651GS2030-GS,GS,01011980,1,100,GS,0,2,1,,1.000000,
BSE,8,BOND,BOND,F,01011980,1,1,F,0,2,1,,1.000000,
NSE,26000,Nifty 50,Nifty 50,IDX,01011980,5,1,,0,2,1,,1.000000,
NSE,26008,Nifty IT,Nifty IT,IDX,01011980,0,1,,0,2,1,,1.000000,
NSE,26062,NIFTY SMLCAP 250,NIFTY SMLCAP 250,IDX,01011980,5,1,,0,2,1,,1.000000,
BSE,1,SENSEX,SENSEX,IDX,01011980,1,1,,0,2,1,,1.000000,
BSE,47,SNSX50,SNSX50,IDX,01011980,1,1,,0,2,1,,1.000000,
NSE,20,TWICE,TWICE-EQ,EQ,01011980,5,1,EQ,0,2,1,,1.000000,
NSE,21,TWICE,TWICE-BE,BE,01011980,5,1,BE,0,2,1,,1.000000,
NFO,30,RELIANCE,RELIANCE28JAN27F,FUTSTK,28012027,10,500,XX,-1,2,1,,1.000000,
NSE,x,WRONG,WRONG-EQ,EQ,01011980,5,1,EQ,0,2,1,,1.000000,
NSE,31,SHORT,SHORT-EQ,EQ";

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
            let asked = BrokerSymbolV1::new(exchange, symbol);
            let found = list.find(&asked).map(|one| one.code.as_str());
            assert_eq!(found, name, "{exchange}:{symbol}");
        }
    }

    #[test]
    fn a_code_counts_more_than_a_name() {
        let list = list(LINES).unwrap();
        let mut asked = BrokerSymbolV1::new("NSE", "BANKNIFTY");
        for (code, symbol) in [
            ("NSE|26000", Some("NIFTY")),
            // Two that have one name are told apart by their codes.
            ("NSE|21", Some("TWICE")),
            ("NFO|30", None),
            ("NSE|1", None),
        ] {
            asked.code = Some(code.to_string());
            let found = list.find(&asked).map(|one| one.symbol.as_str());
            assert_eq!(found, symbol, "{code}");
        }
    }

    #[test]
    fn the_list_has_everything_that_is_known_by_its_name() {
        let list = list(LINES).unwrap();
        let (share, index) = (BrokerSymbolKindV1::Share, BrokerSymbolKindV1::Index);
        let shares = list.of_kinds(&[share]);
        let codes: Vec<_> = shares.iter().map(|one| one.code.as_str()).collect();
        assert_eq!(codes, ["NSE|2885", "BSE|500325", "NSE|2031", "NSE|9"]);
        assert_eq!(list.of_kinds(&[index]).len(), 5);
        assert_eq!(
            list.of_kinds(&[share, index, BrokerSymbolKindV1::Future])
                .len(),
            9
        );
        assert!(list.of_kinds(&[BrokerSymbolKindV1::Call]).is_empty());
        for one in list.of_kinds(&[share, index]) {
            let asked = BrokerSymbolV1::new(&one.exchange, &one.symbol);
            assert_eq!(list.find(&asked), Some(&one));
        }
        let bse = &shares[1];
        assert_eq!(
            bse.description.as_deref(),
            Some("RELIANCE, INDUSTRIES LTD.")
        );
        assert_eq!(
            (bse.price_step.as_deref(), bse.lot_size),
            (Some("0.05"), Some(1))
        );
        assert_eq!(bse.isin.as_deref(), Some("INE002A01018"));
        assert_eq!(
            (shares[0].name.as_str(), &shares[3].isin),
            ("RELIANCE-EQ", &None)
        );
        let it = &list.of_kinds(&[index])[1];
        assert_eq!(
            (it.name.as_str(), it.symbol.as_str()),
            ("Nifty IT", "NIFTYIT")
        );
        assert_eq!((&it.price_step, it.lot_size), (&None, None));
    }

    #[test]
    fn a_list_of_another_form_is_refused() {
        assert!(list("").is_err());
        assert!(list("<html>,1,2,3,4").is_err());
        // A part of the list is no list.
        assert!(list(LINES.lines().next().unwrap()).is_err());
        let folder = tempfile::TempDir::new().unwrap();
        assert!(List::unpack(b"no archive", folder.path()).is_err());
        assert!(List::kept(folder.path()).is_none());
    }

    #[test]
    fn a_kept_list_gets_old() {
        let folder = tempfile::TempDir::new().unwrap();
        let kept = |loaded: i64| {
            std::fs::write(
                folder.path().join(KEPT),
                format!("{FORM}{loaded}\n{LINES}\n"),
            )
            .unwrap();
            List::kept(folder.path()).unwrap()
        };
        let list = kept(now());
        assert!(list.is_new() && list.is_usable());
        let list = kept(now() - 2 * 86_400);
        assert!(!list.is_new() && list.is_usable());
        let list = kept(now() - OLDEST - 60);
        assert!(!list.is_new() && !list.is_usable());
        // As version 0.1.0 of this plugin kept it.
        std::fs::write(folder.path().join(KEPT), format!("{}\n{LINES}\n", now())).unwrap();
        assert!(List::kept(folder.path()).is_none());
        // The clock of the PC was wrong.
        let list = kept(now() + 86_400);
        assert!(!list.is_new() && !list.is_usable());
    }
}
