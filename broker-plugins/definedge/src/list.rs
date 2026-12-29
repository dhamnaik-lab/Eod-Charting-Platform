//! Definedge's public list of everything that can be traded, and which line of
//! it is which symbol of the app. **Never a similar one.**
//!
//! The list has no heading. Its columns are segment, token, symbol, trading
//! symbol, instrument, expiry, tick size in paise, lot size, option type,
//! strike, decimals, multiplier, ISIN, price multiplier and company. Shares,
//! indices, and the futures and options of `NFO`, `BFO` and `MCX` are read.
//! Bonds and currencies are not.
//!
//! **The past of a future is not all its own.** Definedge gives one series for
//! the nearest contract of an underlying, one for the next, and so on. When a
//! contract ends, each series goes on with the one after it. So what it has of
//! `CRUDEOIL` of January before the December contract has ended, is December.
//! This was seen on 29 December 2026: the prices were those that another broker
//! has for the older contracts, on every day. [`List::own_start`] says from when
//! on a series is that of the contract.
//!
//! These are over 120,000 lines, so they are kept as they are, and one is only
//! read when it is asked for.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io::{BufRead, BufReader, Cursor, Read};
use std::path::Path;

use eod_broker_kit::broker::{BrokerListedV1, BrokerSymbolKindV1, BrokerSymbolV1};
use eod_broker_kit::price_text;
use zip::ZipArchive;

use crate::time::{last_time_of_day, now, start_of_date, start_of_day, DAY_S};

/// Kept in the folder that the app gives this plugin.
const KEPT: &str = "symbols.csv";
/// Written before the time. Another form is loaded again.
const FORM: &str = "4 ";
/// Which contract ended before which, from every list that was loaded: a list
/// does not have those that have ended.
const ENDS: &str = "ends.csv";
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
    lines: Vec<String>,
    /// The app's `EXCHANGE:SYMBOL`, and the place in `lines`. `None` for two
    /// that cannot be told apart.
    names: HashMap<String, Option<u32>>,
    /// Definedge's `NSE|2885`.
    codes: HashMap<String, u32>,
    /// The last days of the futures of each `EXCHANGE:UNDERLYING`.
    futures: BTreeMap<String, BTreeSet<String>>,
}

fn full_name(exchange: &str, symbol: &str) -> String {
    format!("{exchange}:{symbol}")
}

impl List {
    /// With a code, the code alone counts.
    pub fn find(&self, symbol: &BrokerSymbolV1) -> Option<BrokerListedV1> {
        let place = match &symbol.code {
            Some(code) => *self.codes.get(code)?,
            None => {
                let name = full_name(&symbol.exchange, &symbol.symbol);
                (*self.names.get(&name)?)?
            }
        };
        read(&self.lines[place as usize])
    }

    /// Without those that cannot be told apart by their names.
    pub fn of_kinds(&self, kinds: &[BrokerSymbolKindV1]) -> Vec<BrokerListedV1> {
        let mut places: Vec<_> = self.names.values().copied().flatten().collect();
        places.sort_unstable();
        let lines = places.into_iter().map(|place| &self.lines[place as usize]);
        lines
            .filter_map(|line| read(line))
            .filter(|one| kinds.contains(&one.kind))
            .collect()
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
        let lines = wanted_lines(packed)
            .map_err(|_| "Definedge's list of symbols is damaged.".to_string())?;
        let loaded = now();
        let text = format!("{FORM}{loaded}\n{}\n", lines.join("\n"));
        let list = Self::new(loaded, lines.into_iter())?;
        list.note_ends(folder);
        // When it cannot be kept, it is loaded again the next time.
        let new = folder.join("symbols.new");
        if fs::write(&new, text).is_ok() {
            let _ = fs::rename(&new, folder.join(KEPT));
        }
        Ok(list)
    }

    fn new(loaded: i64, lines: impl Iterator<Item = String>) -> Result<Self, String> {
        let (mut kept, mut names) = (Vec::new(), HashMap::new());
        let mut codes = HashMap::new();
        let mut futures: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        let mut has = [false; 4];
        for line in lines {
            let Some(one) = read(&line) else {
                continue;
            };
            match one.exchange.as_str() {
                "NSE" => has[0] = true,
                "BSE" => has[1] = true,
                "NSE_INDEX" => has[2] = true,
                "BSE_INDEX" => has[3] = true,
                _ => {}
            }
            let place = u32::try_from(kept.len()).map_err(|_| "Definedge's list is too long.")?;
            names
                .entry(full_name(&one.exchange, &one.app_symbol()))
                .and_modify(|other| *other = None)
                .or_insert(Some(place));
            if let (BrokerSymbolKindV1::Future, Some(last)) = (one.kind, one.expiry) {
                let name = full_name(&one.exchange, &one.symbol);
                futures.entry(name).or_default().insert(last);
            }
            codes.insert(one.code, place);
            kept.push(line);
        }
        if has.contains(&false) {
            return Err("Definedge's list of symbols has another form than expected.".to_string());
        }
        Ok(Self {
            loaded,
            lines: kept,
            names,
            codes,
            futures,
        })
    }

    /// Adds each future of this list with the one that ends before it. The two
    /// stand side by side in one list, so there is none between them.
    fn note_ends(&self, folder: &Path) {
        let mut ends = noted_ends(folder);
        for (name, days) in &self.futures {
            for (before, day) in days.iter().zip(days.iter().skip(1)) {
                ends.insert(format!("{name},{day}"), before.clone());
            }
        }
        let lines = ends.iter().map(|(one, before)| format!("{one},{before}\n"));
        let new = folder.join("ends.new");
        // Without it, the start of a contract is only estimated.
        if fs::write(&new, lines.collect::<String>()).is_ok() {
            let _ = fs::rename(&new, folder.join(ENDS));
        }
    }

    /// From when on Definedge's past of a future is that of this contract, in
    /// seconds since 1970. `None` for anything else, which has its own.
    ///
    /// When it is not known on which day the contract before it ended, a later
    /// day is taken: some days less are better than prices of another contract.
    pub fn own_start(&self, one: &BrokerListedV1, now: i64, folder: &Path) -> Option<i64> {
        if one.kind != BrokerSymbolKindV1::Future {
            return None;
        }
        let name = full_name(&one.exchange, &one.symbol);
        let start = |day: &String| start_of_date(day);
        let days = self.futures.get(&name);
        let coming: Vec<&String> = days
            .into_iter()
            .flatten()
            .filter(|day| start(day).is_some_and(|day| day >= start_of_day(now)))
            .collect();
        let Some(nearest) = coming.first() else {
            // Every contract of this list has ended. It is too old for this.
            return Some(now);
        };
        if let Some(before) = noted_ends(folder).get(&format!("{name},{nearest}")) {
            return start(before).map(|day| day + DAY_S);
        }
        let apart = coming.iter().zip(coming.iter().skip(1));
        let apart = apart.filter_map(|(one, next)| Some((start(next)? - start(one)?) / DAY_S));
        // Months are not equally long, and a holiday moves the last day.
        let at_least = match apart.min() {
            Some(days) if days > 35 => days - 5,
            _ => 26,
        };
        start(nearest).map(|day| day - (at_least - 1) * DAY_S)
    }
}

/// `EXCHANGE:UNDERLYING,LAST DAY` of a future, and the last day of the one before.
fn noted_ends(folder: &Path) -> BTreeMap<String, String> {
    let text = fs::read_to_string(folder.join(ENDS)).unwrap_or_default();
    let pairs = text.lines().filter_map(|line| line.rsplit_once(','));
    pairs
        .map(|(one, before)| (one.to_string(), before.to_string()))
        .collect()
}

fn wanted_lines(packed: &[u8]) -> Result<Vec<String>, Box<dyn std::error::Error>> {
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

/// `None` for a line of another kind, and for one that is not whole.
fn read(line: &str) -> Option<BrokerListedV1> {
    // The company at the end may have a comma in its name.
    let columns: Vec<_> = line
        .trim_end()
        .splitn(COLUMNS, ',')
        .map(str::trim)
        .collect();
    let [segment, token, symbol, trading, series, expiry, paise, lot, side, strike, decimals, multiplier, isin, per_price, company] =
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
        ("NFO" | "BFO", "FUTIDX" | "FUTSTK") | ("MCX", "FUTCOM" | "FUTIDX") => {
            (BrokerSymbolKindV1::Future, segment.into(), symbol.into())
        }
        ("NFO" | "BFO", "OPTIDX" | "OPTSTK") | ("MCX", "OPTFUT") => {
            let kind = match side {
                "CE" => BrokerSymbolKindV1::Call,
                "PE" => BrokerSymbolKindV1::Put,
                _ => return None,
            };
            (kind, segment.into(), symbol.into())
        }
        _ => return None,
    };
    let text = |text: &str| (!text.is_empty()).then(|| text.to_string());
    let number = |text: &str| text.parse::<u64>().ok().filter(|number| *number > 0);
    let lot_size = match kind {
        BrokerSymbolKindV1::Index => None,
        BrokerSymbolKindV1::Share => number(lot),
        _ => Some(units(lot, per_price)?),
    };
    let one = BrokerListedV1 {
        code: format!("{segment}|{token}"),
        name: text(trading).unwrap_or_else(|| symbol.clone()),
        description: text(company),
        kind,
        exchange,
        symbol,
        expiry: if kind.is_contract() {
            Some(day(expiry)?)
        } else {
            None
        },
        strike: if kind.is_option() {
            Some(strike_price(strike, decimals, multiplier)?)
        } else {
            None
        },
        lot_size,
        price_step: number(paise).map(|paise| price_text(paise, 2)),
        // Definedge writes other things there for a few.
        isin: text(isin).filter(|isin| isin.len() == 12 && isin.starts_with("IN")),
    };
    one.check().is_ok().then_some(one)
}

/// `29122026` as `2026-12-29`.
fn day(text: &str) -> Option<String> {
    let digits = text.len() == 8 && text.bytes().all(|byte| byte.is_ascii_digit());
    digits.then(|| format!("{}-{}-{}", &text[4..], &text[2..4], &text[..2]))
}

/// The strike is written without its decimals. It has to be exact.
fn strike_price(strike: &str, decimals: &str, multiplier: &str) -> Option<String> {
    let (strike, decimals): (u64, usize) = (strike.parse().ok()?, decimals.parse().ok()?);
    let multiplier: u64 = multiplier.parse().ok().filter(|by| *by > 0)?;
    (strike > 0 && strike % multiplier == 0 && decimals <= 8)
        .then(|| price_text(strike / multiplier, decimals))
}

/// How many times the price one lot is worth. One lot of `GOLD` is 1 kg, and
/// its price is for 10 g: 100.
fn units(lot: &str, per_price: &str) -> Option<u64> {
    const PARTS: u64 = 1_000_000;
    let (whole, part) = per_price.split_once('.').unwrap_or((per_price, ""));
    let digits = part.len() <= 6 && part.bytes().all(|byte| byte.is_ascii_digit());
    let part: u64 = digits
        .then(|| format!("{part:0<6}").parse().ok())
        .flatten()?;
    let per_price = whole.parse::<u64>().ok()?.checked_mul(PARTS)? + part;
    let units = lot.parse::<u64>().ok()?.checked_mul(per_price)?;
    (units > 0 && units % PARTS == 0).then_some(units / PARTS)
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
    use crate::time::{now, start_of_date};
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
NFO,101541,DRREDDY,DRREDDY25JAN27C1250,OPTSTK,25012027,5,625,CE,125000,2,1,,1.000000,
NFO,101542,DRREDDY,DRREDDY25JAN27C1252.5,OPTSTK,25012027,5,625,CE,125250,2,1,,1.000000,
BFO,845798,SENSEX,SENSEX2712190100PE,OPTIDX,21012027,5,25,PE,9010000,2,1,,1.000000,
MCX,571674,GOLD,GOLD26FEB27P193000,OPTFUT,26022027,50,1,PE,19300000,2,1,,100.000000,
MCX,578630,GOLDGUINEA,GOLDGUINEA31DEC26,FUTCOM,31122026,100,8,XX,0,2,1,,0.125000,
CDS,1,USDINR,USDINR29DEC26F,FUTCUR,29122026,25,1,XX,-1,4,1,,1000.000000,
NFO,41,WRONG,WRONG28JAN27F,FUTSTK,,10,500,XX,-1,2,1,,1.000000,
NFO,42,WRONG,WRONG28JAN27X5,OPTSTK,28012027,10,500,XX,500,2,1,,1.000000,
NFO,43,WRONG,WRONG28JAN27C0,OPTSTK,28012027,10,500,CE,0,2,1,,1.000000,
MCX,44,WRONG,WRONG28JAN27,FUTCOM,28012027,10,1,XX,0,2,1,,0.125000,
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
            // The underlying is no contract.
            ("NFO", "RELIANCE", None),
            ("NFO", "RELIANCE-28JAN2027-FUT", Some("NFO|30")),
            ("NFO", "RELIANCE-29JAN2027-FUT", None),
            ("NSE", "RELIANCE-28JAN2027-FUT", None),
            ("NFO", "DRREDDY-25JAN2027-1250-CE", Some("NFO|101541")),
            ("NFO", "DRREDDY-25JAN2027-1252.5-CE", Some("NFO|101542")),
            ("NFO", "DRREDDY-25JAN2027-1250-PE", None),
            ("BFO", "SENSEX-21JAN2027-90100-PE", Some("BFO|845798")),
            ("MCX", "GOLD-26FEB2027-193000-PE", Some("MCX|571674")),
            ("MCX", "GOLDGUINEA-31DEC2026-FUT", Some("MCX|578630")),
            ("CDS", "USDINR-29DEC2026-FUT", None),
        ] {
            let asked = BrokerSymbolV1::new(exchange, symbol);
            let found = list.find(&asked).map(|one| one.code);
            assert_eq!(found.as_deref(), name, "{exchange}:{symbol}");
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
            ("NFO|30", Some("RELIANCE")),
            ("NSE|1", None),
            ("CDS|1", None),
            ("NFO|41", None),
        ] {
            asked.code = Some(code.to_string());
            let found = list.find(&asked).map(|one| one.symbol);
            assert_eq!(found.as_deref(), symbol, "{code}");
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
        let (future, call) = (BrokerSymbolKindV1::Future, BrokerSymbolKindV1::Call);
        assert_eq!(list.of_kinds(&[share, index, future]).len(), 11);
        for one in list.of_kinds(&[share, index, future, call, BrokerSymbolKindV1::Put]) {
            let asked = BrokerSymbolV1::new(&one.exchange, one.app_symbol());
            assert_eq!(list.find(&asked), Some(one));
        }
        // One lot of gold is 1 kg at a price for 10 g, and of guineas 8 g at one for 8 g.
        let find = |exchange, symbol| list.find(&BrokerSymbolV1::new(exchange, symbol)).unwrap();
        let gold = find("MCX", "GOLD-26FEB2027-193000-PE");
        assert_eq!(
            (gold.lot_size, gold.strike.as_deref()),
            (Some(100), Some("193000.00"))
        );
        assert_eq!(gold.expiry.as_deref(), Some("2027-02-26"));
        assert_eq!(find("MCX", "GOLDGUINEA-31DEC2026-FUT").lot_size, Some(1));
        assert_eq!(find("NFO", "RELIANCE-28JAN2027-FUT").lot_size, Some(500));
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

    /// Days of three underlyings, as their contracts really ended in 2026.
    #[test]
    fn a_future_has_only_the_past_since_the_contract_before_it_ended() {
        let future = |symbol: &str, day: &str| {
            format!(
                "MCX,{}{day},{symbol},{symbol}{day},FUTCOM,{day},100,1,XX,0,2,1,,1.000000,",
                symbol.len()
            )
        };
        let with = |days: &[(&str, &str)]| {
            let futures: Vec<_> = days.iter().map(|(name, day)| future(name, day)).collect();
            list(&format!("{LINES}\n{}", futures.join("\n"))).unwrap()
        };
        let folder = tempfile::tempdir().unwrap();
        let start = |list: &List, symbol: &str, today: &str| {
            let one = list.find(&BrokerSymbolV1::new("MCX", symbol)).unwrap();
            let now = start_of_date(today).unwrap() + 40_000;
            list.own_start(&one, now, folder.path())
        };
        let day = |text: &str| Some(start_of_date(text).unwrap());
        // The one before is not in the list any more, so a later day is taken.
        // The December contracts ended on the 18th and on the 4th.
        let late = with(&[
            ("CRUDEOIL", "19012027"),
            ("CRUDEOIL", "19022027"),
            ("GOLD", "05022027"),
            ("GOLD", "05042027"),
        ]);
        for symbol in ["CRUDEOIL-19JAN2027-FUT", "CRUDEOIL-19FEB2027-FUT"] {
            assert_eq!(start(&late, symbol, "2026-12-29"), day("2026-12-25"));
        }
        let gold = "GOLD-05FEB2027-FUT";
        assert_eq!(start(&late, gold, "2026-12-29"), day("2026-12-14"));

        // A list of before had it, so the very day is known.
        let early = with(&[
            ("CRUDEOIL", "18122026"),
            ("CRUDEOIL", "19012027"),
            ("GOLD", "04122026"),
            ("GOLD", "05022027"),
        ]);
        early.note_ends(folder.path());
        late.note_ends(folder.path());
        let crude = "CRUDEOIL-19JAN2027-FUT";
        assert_eq!(start(&late, crude, "2026-12-29"), day("2026-12-19"));
        assert_eq!(start(&late, gold, "2026-12-29"), day("2026-12-05"));
        // On its last day, the older one still has the first series.
        assert!(start(&early, crude, "2026-12-18") < day("2026-12-01"));
        // The next contract goes on after January has ended.
        let february = "CRUDEOIL-19FEB2027-FUT";
        assert_eq!(start(&late, february, "2027-01-20"), day("2027-01-20"));
        // Nothing else has such a series.
        let share = late.find(&BrokerSymbolV1::new("NSE", "RELIANCE")).unwrap();
        assert_eq!(late.own_start(&share, now(), folder.path()), None);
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
        // As versions 0.1.0 and 0.3.0 of this plugin kept it: without contracts.
        for old in ["", "2 "] {
            let text = format!("{old}{}\n{LINES}\n", now());
            std::fs::write(folder.path().join(KEPT), text).unwrap();
            assert!(List::kept(folder.path()).is_none());
        }
        // The clock of the PC was wrong.
        let list = kept(now() + 86_400);
        assert!(!list.is_new() && !list.is_usable());
    }
}
