//! Upstox's public lists of NSE and BSE, and which line of them is which
//! symbol of the app. **Never a similar one.**
//!
//! Shares and indices are read. Bonds, futures and options are not.
//!
//! A symbol is known by its `instrument_key`, such as `NSE_EQ|INE002A01018`.
//! The number of the exchange is not used: Upstox's document says that it can
//! be given to another symbol later.

use std::borrow::Cow;
use std::collections::hash_map::Entry;
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::Path;

use eod_broker_kit::broker::{BrokerListedV1, BrokerSymbolKindV1, BrokerSymbolV1};
use eod_broker_kit::price_text;
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

use crate::time::{last_time_of_day, now, DAY_S};

/// Kept in the folder that the app gives this plugin.
const KEPT: &str = "symbols.json";
/// Another form is loaded again.
const FORM: u32 = 1;
/// A long weekend. A list that is older than this is not trusted.
const OLDEST: i64 = 4 * DAY_S;
const LONGEST_LIST: u64 = 512 * 1024 * 1024;

/// Shares, also those that are traded only for delivery and those of small
/// companies, as in the Definedge plugin. The other series are bonds and the like.
const NSE_SHARES: [&str; 6] = ["EQ", "BE", "BZ", "SM", "ST", "SZ"];
const BSE_BONDS: [&str; 2] = ["F", "G"];

/// Indices whose names have other letters in the app. Both brokers use the
/// exchange's names, so these are the pairs of the Definedge plugin.
const INDEX_NAMES: [(&str, &str); 5] = [
    ("NSE_INDEX|Nifty 50", "NIFTY"),
    ("NSE_INDEX|Nifty Bank", "BANKNIFTY"),
    ("NSE_INDEX|Nifty Fin Service", "FINNIFTY"),
    ("NSE_INDEX|NIFTY MID SELECT", "MIDCPNIFTY"),
    ("BSE_INDEX|SNSX50", "SENSEX50"),
];

/// One line of Upstox's list.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Line<'a> {
    #[serde(borrow)]
    segment: Cow<'a, str>,
    #[serde(borrow)]
    instrument_type: Cow<'a, str>,
    #[serde(borrow)]
    instrument_key: Cow<'a, str>,
    #[serde(borrow)]
    trading_symbol: Cow<'a, str>,
    #[serde(borrow)]
    name: Option<Cow<'a, str>>,
    #[serde(borrow)]
    isin: Option<Cow<'a, str>>,
    lot_size: Option<f64>,
    /// In paise.
    tick_size: Option<f64>,
}

/// As it is kept.
#[derive(Serialize, Deserialize)]
struct Kept {
    form: u32,
    /// When it was loaded, in seconds since 1970.
    loaded: i64,
    /// Lines of shares and indices that were left out, because it is not clear
    /// which symbol they are.
    unclear: usize,
    symbols: Vec<BrokerListedV1>,
}

pub struct List {
    kept: Kept,
    /// The app's `EXCHANGE:SYMBOL`.
    names: HashMap<String, usize>,
    codes: HashMap<String, usize>,
}

fn full_name(exchange: &str, symbol: &str) -> String {
    format!("{exchange}:{symbol}")
}

impl List {
    /// With a code, the code alone counts.
    pub fn find(&self, symbol: &BrokerSymbolV1) -> Option<&BrokerListedV1> {
        let place = match &symbol.code {
            Some(code) => self.codes.get(code),
            None => self.names.get(&full_name(&symbol.exchange, &symbol.symbol)),
        };
        place.map(|place| &self.kept.symbols[*place])
    }

    pub fn of_kinds(&self, kinds: &[BrokerSymbolKindV1]) -> Vec<BrokerListedV1> {
        let all = self.kept.symbols.iter();
        all.filter(|one| kinds.contains(&one.kind))
            .cloned()
            .collect()
    }

    /// Upstox makes a new list at about 6 in the morning.
    pub fn is_new(&self) -> bool {
        (last_time_of_day(now(), 6, 30)..=now()).contains(&self.kept.loaded)
    }

    pub fn is_usable(&self) -> bool {
        (now() - OLDEST..=now()).contains(&self.kept.loaded)
    }

    /// The list of an earlier start.
    pub fn of_folder(folder: &Path) -> Option<Self> {
        let kept: Kept = serde_json::from_slice(&fs::read(folder.join(KEPT)).ok()?).ok()?;
        (kept.form == FORM).then(|| Self::new(kept))
    }

    /// Reads the lists that were just loaded, and keeps what is needed of them.
    pub fn unpack(packed: &[Vec<u8>], folder: &Path) -> Result<Self, String> {
        let damaged = || "Upstox's list of symbols is damaged.".to_string();
        let (mut symbols, mut unclear) = (Vec::new(), 0);
        for one in packed {
            let mut text = Vec::new();
            let mut file = GzDecoder::new(one.as_slice()).take(LONGEST_LIST);
            file.read_to_end(&mut text).map_err(|_| damaged())?;
            let lines: Vec<&RawValue> = serde_json::from_slice(&text).map_err(|_| damaged())?;
            for line in lines {
                // One that is not as the others is no reason to lose them.
                let line = serde_json::from_str::<Line>(line.get());
                match line.map_or(Some(Err(Unclear)), |line| read(&line)) {
                    Some(Ok(symbol)) => symbols.push(symbol),
                    Some(Err(Unclear)) => unclear += 1,
                    None => {}
                }
            }
        }
        for exchange in ["NSE", "BSE", "NSE_INDEX", "BSE_INDEX"] {
            if !symbols.iter().any(|one| one.exchange == exchange) {
                return Err("Upstox's list of symbols has another form than expected.".to_string());
            }
        }
        let (symbols, twice) = told_apart(symbols);
        let list = Self::new(Kept {
            form: FORM,
            loaded: now(),
            unclear: unclear + twice,
            symbols,
        });
        // When it cannot be kept, it is loaded again the next time.
        let new = folder.join("symbols.new");
        if let Ok(text) = serde_json::to_vec(&list.kept) {
            if fs::write(&new, text).is_ok() {
                let _ = fs::rename(&new, folder.join(KEPT));
            }
        }
        Ok(list)
    }

    fn new(kept: Kept) -> Self {
        let all = || kept.symbols.iter().enumerate();
        let names = all().map(|(place, one)| (full_name(&one.exchange, &one.symbol), place));
        let codes = all().map(|(place, one)| (one.code.clone(), place));
        Self {
            names: names.collect(),
            codes: codes.collect(),
            kept,
        }
    }
}

/// Without those that have the name or the code of another one, and how many
/// these were. The very same line twice is one.
fn told_apart(mut symbols: Vec<BrokerListedV1>) -> (Vec<BrokerListedV1>, usize) {
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut good = vec![true; symbols.len()];
    let mut same = 0;
    for (place, one) in symbols.iter().enumerate() {
        for key in [full_name(&one.exchange, &one.symbol), one.code.clone()] {
            match seen.entry(key) {
                Entry::Vacant(free) => {
                    free.insert(place);
                }
                Entry::Occupied(other) if symbols[*other.get()] == *one => {
                    // Found once by the name and once by the code.
                    same += usize::from(good[place]);
                    good[place] = false;
                }
                Entry::Occupied(other) => {
                    good[*other.get()] = false;
                    good[place] = false;
                }
            }
        }
    }
    let left_out = good.iter().filter(|good| !**good).count() - same;
    let mut good = good.into_iter();
    symbols.retain(|_| good.next().unwrap_or(false));
    (symbols, left_out)
}

/// A share or an index, and it cannot be said which one.
struct Unclear;

/// `None` for a line of another kind.
fn read(line: &Line) -> Option<Result<BrokerListedV1, Unclear>> {
    let is_text = |text: &str| !text.trim().is_empty();
    let key = line.instrument_key.as_ref();
    let (kind, exchange) = match (line.segment.as_ref(), line.instrument_type.as_ref()) {
        ("NSE_INDEX" | "BSE_INDEX", _) => (BrokerSymbolKindV1::Index, line.segment.as_ref()),
        ("NSE_EQ", series) if NSE_SHARES.contains(&series) => (BrokerSymbolKindV1::Share, "NSE"),
        ("BSE_EQ", series) if !BSE_BONDS.contains(&series) => (BrokerSymbolKindV1::Share, "BSE"),
        _ => return None,
    };
    let in_segment = key
        .strip_prefix(line.segment.as_ref())
        .and_then(|rest| rest.strip_prefix('|'));
    let Some(own) = in_segment.filter(|own| is_text(own)) else {
        return Some(Err(Unclear));
    };
    let is_index = kind == BrokerSymbolKindV1::Index;
    let (name, symbol) = if is_index {
        (own, index_name(key, own))
    } else {
        let symbol = line.trading_symbol.as_ref();
        (symbol, symbol.to_string())
    };
    let whole = |number: Option<f64>| number.filter(|number| *number >= 1.0);
    let paise = whole(line.tick_size);
    if paise.is_some_and(|paise| paise.fract() != 0.0) {
        // Its prices would have more decimals than are read here.
        return Some(Err(Unclear));
    }
    let text = |text: &Option<Cow<str>>| text.as_deref().filter(|t| is_text(t)).map(String::from);
    let one = BrokerListedV1 {
        code: key.to_string(),
        name: name.to_string(),
        description: text(&line.name),
        kind,
        exchange: exchange.to_string(),
        symbol,
        expiry: None,
        strike: None,
        lot_size: whole(line.lot_size)
            .filter(|_| !is_index)
            .map(|lot| lot as u64),
        price_step: paise.map(|paise| price_text(paise as u64, 2)),
        isin: text(&line.isin).filter(|isin| isin.len() == 12),
    };
    Some(one.check().map(|()| one).map_err(|_| Unclear))
}

/// The app writes the names of indices in capitals, without spaces.
fn index_name(key: &str, name: &str) -> String {
    match INDEX_NAMES.iter().find(|(theirs, _)| *theirs == key) {
        Some((_, ours)) => ours.to_string(),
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
    use eod_broker_kit::broker::{BrokerSymbolKindV1, BrokerSymbolV1};
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;
    use std::path::Path;

    /// Lines in the form of Upstox's document, with made-up values in some.
    const NSE: &str = r#"[
{"segment":"NSE_EQ","name":"RELIANCE INDUSTRIES LTD","exchange":"NSE","isin":"INE002A01018","instrument_type":"EQ","instrument_key":"NSE_EQ|INE002A01018","lot_size":1,"freeze_quantity":100000.0,"exchange_token":"2885","tick_size":10.0,"trading_symbol":"RELIANCE","short_name":"Reliance","security_type":"NORMAL","cas_eligible":true},
{"segment":"NSE_EQ","name":"MAHINDRA \u0026 MAHINDRA LTD","isin":"INE101A01026","instrument_type":"EQ","instrument_key":"NSE_EQ|INE101A01026","lot_size":1,"tick_size":5.0,"trading_symbol":"M\u0026M"},
{"segment":"NSE_EQ","name":"NEW LTD","isin":"INE000000001","instrument_type":"SM","instrument_key":"NSE_EQ|INE000000001","lot_size":1200,"tick_size":5.0,"trading_symbol":"NEWNAME"},
{"segment":"NSE_EQ","name":"651GS2030","isin":"IN0000000001","instrument_type":"GS","instrument_key":"NSE_EQ|IN0000000001","lot_size":100,"tick_size":1.0,"trading_symbol":"651GS2030"},
{"segment":"NSE_EQ","isin":"INE000000002","instrument_type":"EQ","instrument_key":"NSE_EQ|INE000000002","tick_size":5.0,"trading_symbol":"TWICE"},
{"segment":"NSE_EQ","isin":"INE000000003","instrument_type":"BE","instrument_key":"NSE_EQ|INE000000003","tick_size":5.0,"trading_symbol":"TWICE"},
{"segment":"NSE_EQ","isin":"INE000000004","instrument_type":"EQ","instrument_key":"NSE_EQ|INE000000004","tick_size":5.0,"trading_symbol":""},
{"segment":"NSE_EQ","isin":"INE000000009","instrument_type":"EQ","instrument_key":null,"trading_symbol":"NOTHING"},
{"segment":"NSE_EQ","isin":"INE000000005","instrument_type":"EQ","instrument_key":"BSE_EQ|INE000000005","tick_size":5.0,"trading_symbol":"WRONG"},
{"segment":"NSE_EQ","isin":"INE000000006","instrument_type":"EQ","instrument_key":"NSE_EQ|INE000000006","tick_size":2.5,"trading_symbol":"FINE"},
{"segment":"NSE_EQ","isin":"INE000000007","instrument_type":"EQ","instrument_key":"NSE_EQ|INE000000007","tick_size":5.0,"trading_symbol":"SAME"},
{"segment":"NSE_EQ","isin":"INE000000007","instrument_type":"EQ","instrument_key":"NSE_EQ|INE000000007","tick_size":5.0,"trading_symbol":"SAME"},
{"segment":"NSE_INDEX","name":"Nifty 50","exchange":"NSE","instrument_type":"INDEX","instrument_key":"NSE_INDEX|Nifty 50","exchange_token":"26000","trading_symbol":"NIFTY"},
{"segment":"NSE_INDEX","name":"Nifty Bank","instrument_type":"INDEX","instrument_key":"NSE_INDEX|Nifty Bank","trading_symbol":"BANKNIFTY"},
{"segment":"NSE_INDEX","name":"Nifty Fin Service","instrument_type":"INDEX","instrument_key":"NSE_INDEX|Nifty Fin Service","trading_symbol":"FINNIFTY"},
{"segment":"NSE_INDEX","name":"NIFTY MID SELECT","instrument_type":"INDEX","instrument_key":"NSE_INDEX|NIFTY MID SELECT","trading_symbol":"MIDCPNIFTY"},
{"segment":"NSE_INDEX","name":"Nifty IT","instrument_type":"INDEX","instrument_key":"NSE_INDEX|Nifty IT","trading_symbol":"NIFTY IT"},
{"segment":"NSE_FO","name":"RELIANCE","instrument_type":"FUT","instrument_key":"NSE_FO|48757","expiry":1769625000000,"weekly":false,"lot_size":500,"tick_size":10.0,"trading_symbol":"RELIANCE FUT 28 JAN 27"}]"#;
    const BSE: &str = r#"[
{"segment":"BSE_EQ","name":"RELIANCE INDUSTRIES LTD.","isin":"INE002A01018","instrument_type":"A","instrument_key":"BSE_EQ|INE002A01018","lot_size":1,"tick_size":5.0,"trading_symbol":"RELIANCE"},
{"segment":"BSE_EQ","name":"BOND","isin":"INE000000008","instrument_type":"F","instrument_key":"BSE_EQ|INE000000008","lot_size":1,"tick_size":1.0,"trading_symbol":"BOND"},
{"segment":"BSE_INDEX","name":"SENSEX","instrument_type":"INDEX","instrument_key":"BSE_INDEX|SENSEX","exchange_token":1,"trading_symbol":"SENSEX"}]"#;

    fn packed(text: &str) -> Vec<u8> {
        let mut file = GzEncoder::new(Vec::new(), Compression::fast());
        file.write_all(text.as_bytes()).unwrap();
        file.finish().unwrap()
    }

    fn list(folder: &Path) -> List {
        List::unpack(&[packed(NSE), packed(BSE)], folder).unwrap()
    }

    #[test]
    fn only_the_very_symbol_is_known() {
        let folder = tempfile::tempdir().unwrap();
        let list = list(folder.path());
        for (exchange, symbol, name) in [
            ("NSE", "RELIANCE", Some("NSE_EQ|INE002A01018")),
            ("BSE", "RELIANCE", Some("BSE_EQ|INE002A01018")),
            ("NSE", "M&M", Some("NSE_EQ|INE101A01026")),
            ("NSE", "NEWNAME", Some("NSE_EQ|INE000000001")),
            ("NSE", "SAME", Some("NSE_EQ|INE000000007")),
            ("NSE_INDEX", "NIFTY", Some("NSE_INDEX|Nifty 50")),
            ("NSE_INDEX", "BANKNIFTY", Some("NSE_INDEX|Nifty Bank")),
            ("NSE_INDEX", "FINNIFTY", Some("NSE_INDEX|Nifty Fin Service")),
            (
                "NSE_INDEX",
                "MIDCPNIFTY",
                Some("NSE_INDEX|NIFTY MID SELECT"),
            ),
            ("NSE_INDEX", "NIFTYIT", Some("NSE_INDEX|Nifty IT")),
            ("BSE_INDEX", "SENSEX", Some("BSE_INDEX|SENSEX")),
            ("NSE", "reliance", None),
            ("NSE", "NIFTY", None),
            ("NSE_INDEX", "NIFTY50", None),
            ("NSE_INDEX", "RELIANCE", None),
            ("NSE", "651GS2030", None),
            ("BSE", "BOND", None),
            ("NSE", "TWICE", None),
            ("NSE", "WRONG", None),
            ("NSE", "FINE", None),
            ("NFO", "RELIANCE-28JAN2027-FUT", None),
        ] {
            let asked = BrokerSymbolV1::new(exchange, symbol);
            let found = list.find(&asked).map(|one| one.code.as_str());
            assert_eq!(found, name, "{exchange}:{symbol}");
        }
        // Two with one name, one without a name, one without a key, one in
        // another segment, and one with half a paisa. The same line twice is
        // one symbol.
        assert_eq!(list.kept.unclear, 6);
    }

    #[test]
    fn a_code_counts_more_than_a_name() {
        let folder = tempfile::tempdir().unwrap();
        let list = list(folder.path());
        let mut asked = BrokerSymbolV1::new("NSE", "BANKNIFTY");
        for (code, symbol) in [
            ("NSE_INDEX|Nifty Bank", Some("BANKNIFTY")),
            ("NSE_EQ|INE101A01026", Some("M&M")),
            ("NSE|26009", None),
            ("NSE_FO|48757", None),
        ] {
            asked.code = Some(code.to_string());
            let found = list.find(&asked).map(|one| one.symbol.as_str());
            assert_eq!(found, symbol, "{code}");
        }
    }

    #[test]
    fn the_list_says_what_is_needed_of_a_symbol() {
        let folder = tempfile::tempdir().unwrap();
        let list = list(folder.path());
        let shares = list.of_kinds(&[BrokerSymbolKindV1::Share]);
        let first = &shares[0];
        assert_eq!(
            (first.name.as_str(), first.description.as_deref()),
            ("RELIANCE", Some("RELIANCE INDUSTRIES LTD"))
        );
        assert_eq!(
            (first.price_step.as_deref(), first.lot_size),
            (Some("0.10"), Some(1))
        );
        assert_eq!(first.isin.as_deref(), Some("INE002A01018"));
        assert_eq!((shares.len(), shares[2].lot_size), (5, Some(1_200)));
        let indices = list.of_kinds(&[BrokerSymbolKindV1::Index]);
        assert_eq!((indices.len(), indices[0].name.as_str()), (6, "Nifty 50"));
        assert_eq!((&indices[0].price_step, indices[0].lot_size), (&None, None));
        assert!(list.of_kinds(&[BrokerSymbolKindV1::Future]).is_empty());
    }

    #[test]
    fn a_list_of_another_form_is_refused() {
        let folder = tempfile::tempdir().unwrap();
        for wrong in [
            vec![],
            vec![b"no gzip".to_vec()],
            vec![packed("<html>")],
            // Only one of the two.
            vec![packed(NSE)],
            vec![packed(NSE), packed("[]")],
        ] {
            assert!(List::unpack(&wrong, folder.path()).is_err());
        }
        assert!(List::of_folder(folder.path()).is_none());
    }

    #[test]
    fn a_kept_list_gets_old() {
        let folder = tempfile::tempdir().unwrap();
        let _ = list(folder.path());
        let path = folder.path().join(KEPT);
        let text = std::fs::read_to_string(&path).unwrap();
        let loaded = List::of_folder(folder.path()).unwrap().kept.loaded;
        let from = |time: i64| {
            let text = text.replace(&loaded.to_string(), &time.to_string());
            std::fs::write(&path, text).unwrap();
            let list = List::of_folder(folder.path()).unwrap();
            assert!(list.find(&BrokerSymbolV1::new("NSE", "M&M")).is_some());
            (list.is_new(), list.is_usable())
        };
        assert_eq!(from(now()), (true, true));
        assert_eq!(from(now() - 2 * 86_400), (false, true));
        assert_eq!(from(now() - OLDEST - 60), (false, false));
        // The clock of the PC was wrong.
        assert_eq!(from(now() + 86_400), (false, false));
        std::fs::write(&path, text.replace(r#""form":1"#, r#""form":0"#)).unwrap();
        assert!(List::of_folder(folder.path()).is_none());
    }
}
