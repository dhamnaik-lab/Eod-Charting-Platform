//! CA-02C · Mixed price files and date-by-date ownership (pure rules).
//!
//! When two local histories of one instrument hold different bars for the
//! same trading date, each date is judged on its own against official daily
//! quotation evidence. A listing window, a name or a price pattern never
//! assigns a bar. A proven date may be mapped to one history at read time;
//! every other disputed date stays disputed and can only be quarantined.
//! Nothing here reads or writes files, databases or the network.

use crate::event_date_identity::{security_class_from_isin, sha256_hex, Provenance, SecurityClass};
use crate::event_price_window::Quotation;
use eod_plugin_sdk::v1::{ReadTimeDateMapV1, ReadTimeDecisionV1};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const RULE_VERSION: &str = "CA_MIXED_HISTORY_V1";
pub const MAP_VERSION: &str = "READ_TIME_DATE_MAP_V1";
/// Prices are compared to the fourth decimal, the raw file scale.
const PRICE_EPSILON: f64 = 0.00005;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Instrument {
    pub exchange: String,
    pub official_code: Option<String>,
    pub symbol: String,
    pub isin: Option<String>,
    pub security_class: Option<SecurityClass>,
    pub settlement_series: String,
}

/// One row of an official daily quotation file.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialQuotation {
    pub evidence_id: String,
    pub date: String,
    pub official_code: Option<String>,
    pub symbol: Option<String>,
    pub isin: Option<String>,
    pub settlement_series: Option<String>,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: i64,
    pub provenance: Provenance,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarVerdict {
    pub route: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: i64,
    /// `THIS_INSTRUMENT`, `OTHER_INSTRUMENT` or `UNPROVEN`.
    pub verdict: String,
    pub matched_evidence_id: Option<String>,
    pub matched_official_code: Option<String>,
    pub matched_isin: Option<String>,
    pub evidence_sha256: Option<String>,
    pub evidence_row: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DateReview {
    pub date: String,
    /// `PROVEN` or `DISPUTED`.
    pub status: String,
    pub reason: String,
    /// History to read on this date. Present only when proven.
    pub use_route: Option<String>,
    pub bars: Vec<BarVerdict>,
    pub missing_evidence: Vec<String>,
    pub next_action: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub rule_version: String,
    pub instrument: Instrument,
    pub routes: Vec<String>,
    pub dates_compared: usize,
    pub disputed_dates: Vec<DateReview>,
    pub proven_count: usize,
    pub unresolved_count: usize,
    /// False while any disputed date is unresolved.
    pub history_complete: bool,
    pub review_fingerprint: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum MapDecision {
    UseRoute,
    Quarantine,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapEntry {
    pub date: String,
    pub decision: MapDecision,
    pub route: Option<String>,
    pub evidence_sha256: Option<String>,
    pub evidence_row: Option<String>,
}

/// A reviewed, reversible read-time mapping. It changes which stored bar is
/// read on a date. It never changes a stored bar.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadTimeMap {
    pub version: String,
    pub exchange: String,
    pub symbol: String,
    pub rule_version: String,
    pub review_fingerprint: String,
    pub reviewed_at: String,
    pub entries: Vec<MapEntry>,
}

fn same_prices(q: &Quotation, o: &OfficialQuotation) -> bool {
    [
        (q.open, o.open),
        (q.high, o.high),
        (q.low, o.low),
        (q.close, o.close),
    ]
    .iter()
    .all(|(a, b)| (a - b).abs() <= PRICE_EPSILON)
        && q.volume == o.volume
}

fn same_bar(a: &Quotation, b: &Quotation) -> bool {
    [
        (a.open, b.open),
        (a.high, b.high),
        (a.low, b.low),
        (a.close, b.close),
    ]
    .iter()
    .all(|(x, y)| (x - y).abs() <= PRICE_EPSILON)
        && a.volume == b.volume
}

fn clean(value: &Option<String>) -> Option<String> {
    value
        .as_deref()
        .map(|v| v.trim().to_ascii_uppercase())
        .filter(|v| !v.is_empty())
}

fn complete(p: &Provenance) -> bool {
    p.sha256.len() == 64
        && ![
            &p.source,
            &p.source_id,
            &p.reference,
            &p.evidence_date,
            &p.row_locator,
        ]
        .iter()
        .any(|v| v.trim().is_empty())
}

/// Does an official row describe this instrument? Code or full ISIN must
/// match, and nothing stated may contradict class or settlement series.
fn is_instrument(i: &Instrument, o: &OfficialQuotation) -> bool {
    let code = clean(&o.official_code);
    let isin = clean(&o.isin);
    let series = clean(&o.settlement_series);
    let class = isin.as_deref().and_then(security_class_from_isin);
    let wanted_class = i
        .security_class
        .or_else(|| i.isin.as_deref().and_then(security_class_from_isin));
    let code_match = i.official_code.is_some() && code == clean(&i.official_code);
    let isin_match = i.isin.is_some() && isin == clean(&i.isin);
    let contradicts = (code.is_some() && i.official_code.is_some() && !code_match)
        || (isin.is_some() && i.isin.is_some() && !isin_match)
        || matches!((class, wanted_class), (Some(a), Some(b)) if a != b)
        || series.is_some_and(|s| s != i.settlement_series.to_ascii_uppercase());
    (code_match || isin_match) && !contradicts
}

/// Compare every date present in more than one history and review each
/// differing date independently.
pub fn review(
    instrument: &Instrument,
    bars: &[Quotation],
    official: &[OfficialQuotation],
) -> Review {
    let mut by_date: BTreeMap<String, BTreeMap<String, Quotation>> = BTreeMap::new();
    let mut duplicate_dates: Vec<String> = Vec::new();
    for bar in bars {
        let route = bar.route.trim().to_ascii_uppercase();
        let routes = by_date.entry(bar.date.clone()).or_default();
        if let Some(existing) = routes.get(&route) {
            if !same_bar(existing, bar) {
                duplicate_dates.push(bar.date.clone());
            }
            continue;
        }
        routes.insert(
            route.clone(),
            Quotation {
                route,
                ..bar.clone()
            },
        );
    }
    let mut official: Vec<&OfficialQuotation> = official
        .iter()
        .filter(|o| complete(&o.provenance))
        .collect();
    official.sort_by(|a, b| (&a.date, &a.evidence_id).cmp(&(&b.date, &b.evidence_id)));

    let mut routes: Vec<String> = by_date.values().flat_map(|r| r.keys().cloned()).collect();
    routes.sort();
    routes.dedup();
    let mut disputed = Vec::new();
    let mut compared = 0;
    for (date, on_date) in &by_date {
        if on_date.len() < 2 {
            continue;
        }
        compared += 1;
        let list: Vec<&Quotation> = on_date.values().collect();
        if list.windows(2).all(|w| same_bar(w[0], w[1])) && !duplicate_dates.contains(date) {
            continue;
        }
        let day: Vec<&&OfficialQuotation> = official.iter().filter(|o| &o.date == date).collect();
        let own: Vec<&&&OfficialQuotation> = day
            .iter()
            .filter(|o| is_instrument(instrument, o))
            .collect();
        let verdicts: Vec<BarVerdict> = list
            .iter()
            .map(|bar| {
                let matches: Vec<&&&OfficialQuotation> =
                    day.iter().filter(|o| same_prices(bar, o)).collect();
                let this = matches
                    .iter()
                    .filter(|o| is_instrument(instrument, o))
                    .count();
                let other = matches.len() - this;
                let (verdict, hit) = match (this, other) {
                    (1, 0) => (
                        "THIS_INSTRUMENT",
                        matches.iter().find(|o| is_instrument(instrument, o)),
                    ),
                    (0, n) if n >= 1 => ("OTHER_INSTRUMENT", matches.first()),
                    _ => ("UNPROVEN", None),
                };
                BarVerdict {
                    route: bar.route.clone(),
                    open: bar.open,
                    high: bar.high,
                    low: bar.low,
                    close: bar.close,
                    volume: bar.volume,
                    verdict: verdict.to_string(),
                    matched_evidence_id: hit.map(|o| o.evidence_id.clone()),
                    matched_official_code: hit.and_then(|o| clean(&o.official_code)),
                    matched_isin: hit.and_then(|o| clean(&o.isin)),
                    evidence_sha256: hit.map(|o| o.provenance.sha256.clone()),
                    evidence_row: hit.map(|o| o.provenance.row_locator.clone()),
                }
            })
            .collect();
        let proven: Vec<&BarVerdict> = verdicts
            .iter()
            .filter(|v| v.verdict == "THIS_INSTRUMENT")
            .collect();
        let mut missing = Vec::new();
        let (status, reason, use_route, action) = if duplicate_dates.contains(date) {
            ("DISPUTED", "DUPLICATE_BARS_IN_ONE_HISTORY", None,
             "One history holds two different bars for this date. Keep the date out of analysis until reviewed.")
        } else if day.is_empty() {
            missing.push(format!("Official daily quotation file for {date}"));
            ("DISPUTED", "NO_OFFICIAL_QUOTATION", None,
             "Supply the official daily quotation file for this date, or keep the date out of analysis.")
        } else if own.len() != 1 {
            missing.push(format!(
                "Exactly one official quotation of this security on {date}"
            ));
            ("DISPUTED",
             if own.is_empty() { "INSTRUMENT_NOT_IN_OFFICIAL_FILE" } else { "CONFLICTING_OFFICIAL_QUOTATIONS" },
             None,
             "The official file does not give one quotation for this security on this date. Keep the date out of analysis.")
        } else if proven.len() == 1 {
            ("PROVEN", "OFFICIAL_QUOTATION_MATCH", Some(proven[0].route.clone()),
             "One stored bar matches the official quotation of this security. It can be mapped after review.")
        } else {
            missing.push(format!(
                "A stored bar equal to the official quotation of this security on {date}"
            ));
            ("DISPUTED", "NO_STORED_BAR_MATCHES", None,
             "No single stored bar equals the official quotation. Keep the date out of analysis.")
        };
        disputed.push(DateReview {
            date: date.clone(),
            status: status.to_string(),
            reason: reason.to_string(),
            use_route,
            bars: verdicts,
            missing_evidence: missing,
            next_action: action.to_string(),
        });
    }
    let proven_count = disputed.iter().filter(|d| d.status == "PROVEN").count();
    let unresolved_count = disputed.len() - proven_count;
    let digest: Vec<_> = disputed
        .iter()
        .map(|d| {
            (
                &d.date,
                &d.status,
                &d.reason,
                &d.use_route,
                d.bars
                    .iter()
                    .map(|b| {
                        (
                            &b.route,
                            b.open.to_bits(),
                            b.high.to_bits(),
                            b.low.to_bits(),
                            b.close.to_bits(),
                            b.volume,
                            &b.verdict,
                            &b.evidence_sha256,
                            &b.evidence_row,
                        )
                    })
                    .collect::<Vec<_>>(),
            )
        })
        .collect();
    let review_fingerprint = sha256_hex(
        serde_json::json!([RULE_VERSION, instrument, routes, digest])
            .to_string()
            .as_bytes(),
    );
    Review {
        rule_version: RULE_VERSION.to_string(),
        instrument: instrument.clone(),
        routes,
        dates_compared: compared,
        history_complete: unresolved_count == 0,
        proven_count,
        unresolved_count,
        disputed_dates: disputed,
        review_fingerprint,
    }
}

/// Build the mapping a user reviewed. A date may use a history only when the
/// review proved it; any disputed date may be quarantined; nothing else and
/// no undisputed date may be mapped.
pub fn build_map(
    review: &Review,
    reviewed_fingerprint: &str,
    use_proven_dates: &[String],
    quarantine_dates: &[String],
    reviewed_at: &str,
) -> Result<ReadTimeMap, String> {
    if reviewed_fingerprint != review.review_fingerprint {
        return Err(
            "The price histories or evidence changed after review. Review the dates again.".into(),
        );
    }
    if reviewed_at.trim().is_empty() {
        return Err("A reviewed mapping needs its confirmation time.".into());
    }
    let mut entries: BTreeMap<String, MapEntry> = BTreeMap::new();
    for date in use_proven_dates {
        let Some(found) = review
            .disputed_dates
            .iter()
            .find(|d| &d.date == date && d.status == "PROVEN")
        else {
            return Err(format!(
                "{date} is not proven by official evidence and cannot be mapped."
            ));
        };
        let bar = found
            .bars
            .iter()
            .find(|b| Some(&b.route) == found.use_route.as_ref());
        entries.insert(
            date.clone(),
            MapEntry {
                date: date.clone(),
                decision: MapDecision::UseRoute,
                route: found.use_route.clone(),
                evidence_sha256: bar.and_then(|b| b.evidence_sha256.clone()),
                evidence_row: bar.and_then(|b| b.evidence_row.clone()),
            },
        );
    }
    for date in quarantine_dates {
        if !review.disputed_dates.iter().any(|d| &d.date == date) {
            return Err(format!(
                "{date} is not a disputed date and cannot be quarantined."
            ));
        }
        if entries.contains_key(date) {
            return Err(format!("{date} is selected twice."));
        }
        entries.insert(
            date.clone(),
            MapEntry {
                date: date.clone(),
                decision: MapDecision::Quarantine,
                route: None,
                evidence_sha256: None,
                evidence_row: None,
            },
        );
    }
    if entries.is_empty() {
        return Err("Select at least one date.".into());
    }
    Ok(ReadTimeMap {
        version: MAP_VERSION.to_string(),
        exchange: review.instrument.exchange.clone(),
        symbol: review.instrument.symbol.clone(),
        rule_version: RULE_VERSION.to_string(),
        review_fingerprint: review.review_fingerprint.clone(),
        reviewed_at: reviewed_at.to_string(),
        entries: entries.into_values().collect(),
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReadDecision {
    Unmapped,
    UseRoute(String),
    Quarantined,
}

impl ReadTimeMap {
    /// The saved mapping of this instrument. Unreadable text, or a mapping in any other
    /// shape, is no mapping.
    pub fn from_saved(saved: &str, exchange: &str, symbol: &str) -> Option<Self> {
        serde_json::from_str::<Self>(saved)
            .ok()
            .filter(|map| map.valid_for(exchange, symbol))
    }

    pub fn decide(&self, date: &str) -> ReadDecision {
        match self.entries.iter().find(|e| e.date == date) {
            Some(MapEntry {
                decision: MapDecision::UseRoute,
                route: Some(route),
                ..
            }) => ReadDecision::UseRoute(route.clone()),
            Some(_) => ReadDecision::Quarantined,
            None => ReadDecision::Unmapped,
        }
    }

    pub fn quarantined_dates(&self) -> Vec<String> {
        self.entries
            .iter()
            .filter(|e| self.decide(&e.date) == ReadDecision::Quarantined)
            .map(|e| e.date.clone())
            .collect()
    }

    /// A stored map is usable only in the exact shape this version writes.
    pub fn valid_for(&self, exchange: &str, symbol: &str) -> bool {
        self.version == MAP_VERSION
            && self.exchange == exchange
            && self.symbol == symbol
            && !self.entries.is_empty()
            && self.entries.windows(2).all(|w| w[0].date < w[1].date)
            && self.entries.iter().all(|e| {
                e.date.len() == 10 && (e.decision == MapDecision::Quarantine) == e.route.is_none()
            })
    }
}

impl ReadTimeDateMapV1 for ReadTimeMap {
    fn decide(&self, date: &str) -> ReadTimeDecisionV1 {
        match ReadTimeMap::decide(self, date) {
            ReadDecision::Unmapped => ReadTimeDecisionV1::Unmapped,
            ReadDecision::UseRoute(route) => ReadTimeDecisionV1::UseRoute(route),
            ReadDecision::Quarantined => ReadTimeDecisionV1::Quarantined,
        }
    }
}

/// Parse an official BSE daily quotation file in the common UDiFF layout.
/// Rows of any security are kept so that another instrument can be named.
pub fn parse_official_daily_quotations(
    bytes: &[u8],
    source_id: &str,
    reference: &str,
    evidence_date: &str,
) -> Result<Vec<OfficialQuotation>, String> {
    let digest = sha256_hex(bytes);
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(bytes);
    let headers = reader.headers().map_err(|e| e.to_string())?.clone();
    let column = |name: &str| {
        headers
            .iter()
            .position(|h| h.trim_start_matches('\u{feff}').eq_ignore_ascii_case(name))
            .ok_or_else(|| format!("Official daily quotation file is missing column {name}."))
    };
    let (date, code, symbol, isin, series) = (
        column("TradDt")?,
        column("FinInstrmId")?,
        column("TckrSymb")?,
        column("ISIN")?,
        column("SctySrs")?,
    );
    let (open, high, low, close, volume) = (
        column("OpnPric")?,
        column("HghPric")?,
        column("LwPric")?,
        column("ClsPric")?,
        column("TtlTradgVol")?,
    );
    let mut rows = Vec::new();
    for record in reader.records() {
        let record = record.map_err(|e| e.to_string())?;
        let line = record.position().map(|p| p.line()).unwrap_or(0);
        let text = |index: usize| record.get(index).unwrap_or("").trim().to_string();
        let number = |index: usize| text(index).parse::<f64>().ok().filter(|v| v.is_finite());
        let Ok(day) = crate::nse_identity_parsing::parse_identity_date(&text(date)) else {
            return Err(format!(
                "Official daily quotation file has an invalid date on line {line}."
            ));
        };
        let (Some(o), Some(h), Some(l), Some(c), Ok(v)) = (
            number(open),
            number(high),
            number(low),
            number(close),
            text(volume).parse::<i64>(),
        ) else {
            return Err(format!(
                "Official daily quotation file has an invalid number on line {line}."
            ));
        };
        let ticker = text(symbol).to_ascii_uppercase();
        rows.push(OfficialQuotation {
            evidence_id: format!("{reference}:line:{line}"),
            date: day,
            official_code: Some(text(code)).filter(|v| !v.is_empty()),
            settlement_series: Some(
                crate::event_date_identity::settlement_series_for(
                    "BSE",
                    &ticker,
                    Some(&text(series)),
                )
                .to_string(),
            ),
            symbol: Some(ticker).filter(|v| !v.is_empty()),
            isin: Some(text(isin).to_ascii_uppercase()).filter(|v| !v.is_empty()),
            open: o,
            high: h,
            low: l,
            close: c,
            volume: v,
            provenance: Provenance {
                source: "USER_SUPPLIED_OFFICIAL_DAILY_FILE".to_string(),
                source_id: source_id.to_string(),
                reference: reference.to_string(),
                sha256: digest.clone(),
                evidence_date: evidence_date.to_string(),
                row_locator: format!("line:{line}"),
            },
        });
    }
    if rows.is_empty() {
        return Err("Official daily quotation file has no rows.".into());
    }
    Ok(rows)
}

#[cfg(test)]
mod tests;
