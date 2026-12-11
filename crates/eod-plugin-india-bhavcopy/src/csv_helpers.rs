//! Pure Bhavcopy CSV header, numeric/date normalization, OHLC checks, and NSE/BSE index alias mapping.

use crate::calendar_pure::parse_trade_date;
use chrono::{Datelike, NaiveDate};

pub struct IndexAliasFamily {
    pub canonical: &'static str,
    pub symbols: &'static [&'static str],
}

/// Official explicit NSE index rename equivalences (using `normalize_index_key` spelling).
pub const NSE_INDEX_FAMILIES: &[IndexAliasFamily] = &[
    IndexAliasFamily {
        canonical: "NIFTY",
        symbols: &["NIFTY", "NIFTY50", "CNXNIFTY", "SPCNXNIFTY"],
    },
    IndexAliasFamily {
        canonical: "BANKNIFTY",
        symbols: &["BANKNIFTY", "NIFTYBANK", "CNXBANK"],
    },
    IndexAliasFamily {
        canonical: "NIFTYNEXT50",
        symbols: &["NIFTYNEXT50", "CNXNIFTYJUNIOR"],
    },
    IndexAliasFamily {
        canonical: "NIFTY100",
        symbols: &["NIFTY100", "CNX100"],
    },
    IndexAliasFamily {
        canonical: "NIFTY200",
        symbols: &["NIFTY200", "CNX200"],
    },
    IndexAliasFamily {
        canonical: "NIFTY500",
        symbols: &["NIFTY500", "CNX500", "SPCNX500"],
    },
    IndexAliasFamily {
        canonical: "NIFTY100LIQUID15",
        symbols: &["NIFTY100LIQUID15", "LIX15"],
    },
    IndexAliasFamily {
        canonical: "NIFTYMIDCAPLIQUID15",
        symbols: &["NIFTYMIDCAPLIQUID15", "LIX15MIDCAP"],
    },
    IndexAliasFamily {
        canonical: "NIFTYMIDCAP100",
        symbols: &["NIFTYMIDCAP100", "CNXMIDCAP"],
    },
    IndexAliasFamily {
        canonical: "MIDCPNIFTY",
        symbols: &["MIDCPNIFTY", "NIFTYMIDCAPSELECT", "NIFTYMIDSELECT"],
    },
    IndexAliasFamily {
        canonical: "NIFTYMIDCAP150",
        symbols: &["NIFTYMIDCAP150"],
    },
    IndexAliasFamily {
        canonical: "NIFTYSMALLCAP250",
        symbols: &["NIFTYSMALLCAP250", "NIFTYSMLCAP250"],
    },
    IndexAliasFamily {
        canonical: "SMALLCAP100",
        symbols: &[
            "SMALLCAP100",
            "NIFTYSMALLCAP100",
            "NIFTYSMLCAP100",
            "CNXSMALLCAP",
        ],
    },
    IndexAliasFamily {
        canonical: "NIFTYAUTO",
        symbols: &["NIFTYAUTO", "CNXAUTO"],
    },
    IndexAliasFamily {
        canonical: "FINNIFTY",
        symbols: &[
            "FINNIFTY",
            "NIFTYFINSERVICE",
            "NIFTYFINANCIALSERVICE",
            "NIFTYFINANCIALSERVICES",
            "CNXFINANCE",
        ],
    },
    IndexAliasFamily {
        canonical: "NIFTYFMCG",
        symbols: &["NIFTYFMCG", "CNXFMCG"],
    },
    IndexAliasFamily {
        canonical: "NIFTYIT",
        symbols: &["NIFTYIT", "CNXIT"],
    },
    IndexAliasFamily {
        canonical: "NIFTYMEDIA",
        symbols: &["NIFTYMEDIA", "CNXMEDIA"],
    },
    IndexAliasFamily {
        canonical: "NIFTYMETAL",
        symbols: &["NIFTYMETAL", "CNXMETAL"],
    },
    IndexAliasFamily {
        canonical: "NIFTYPHARMA",
        symbols: &["NIFTYPHARMA", "CNXPHARMA"],
    },
    IndexAliasFamily {
        canonical: "NIFTYPSUBANK",
        symbols: &["NIFTYPSUBANK", "CNXPSUBANK"],
    },
    IndexAliasFamily {
        canonical: "NIFTYREALTY",
        symbols: &["NIFTYREALTY", "CNXREALTY"],
    },
    IndexAliasFamily {
        canonical: "NIFTYENERGY",
        symbols: &["NIFTYENERGY", "CNXENERGY"],
    },
    IndexAliasFamily {
        canonical: "NIFTYINFRASTRUCTURE",
        symbols: &["NIFTYINFRASTRUCTURE", "CNXINFRASTRUCTURE"],
    },
    IndexAliasFamily {
        canonical: "NIFTYSERVICESECTOR",
        symbols: &["NIFTYSERVICESECTOR", "CNXSERVICESECTOR"],
    },
    IndexAliasFamily {
        canonical: "NIFTYCOMMODITIES",
        symbols: &["NIFTYCOMMODITIES", "CNXCOMMODITIES"],
    },
    IndexAliasFamily {
        canonical: "NIFTYCONSUMPTION",
        symbols: &["NIFTYCONSUMPTION", "CNXCONSUMPTION"],
    },
    IndexAliasFamily {
        canonical: "NIFTYMNC",
        symbols: &["NIFTYMNC", "CNXMNC"],
    },
    IndexAliasFamily {
        canonical: "NIFTYPSE",
        symbols: &["NIFTYPSE", "CNXPSE"],
    },
    IndexAliasFamily {
        canonical: "NIFTY50SHARIAH",
        symbols: &["NIFTY50SHARIAH", "CNXNIFTYSHARIAH"],
    },
    IndexAliasFamily {
        canonical: "NIFTY500SHARIAH",
        symbols: &["NIFTY500SHARIAH", "CNX500SHARIAH"],
    },
    IndexAliasFamily {
        canonical: "NIFTYSHARIAH25",
        symbols: &["NIFTYSHARIAH25", "CNXSHARIAH25"],
    },
    IndexAliasFamily {
        canonical: "NIFTYDIVIDENDOPPORTUNITIES50",
        symbols: &["NIFTYDIVIDENDOPPORTUNITIES50", "CNXDIVIDENDOPPORTUNITIES"],
    },
    IndexAliasFamily {
        canonical: "NIFTYLOWVOLATILITY50",
        symbols: &["NIFTYLOWVOLATILITY50", "CNXLOWVOLATILITY"],
    },
    IndexAliasFamily {
        canonical: "NIFTYALPHA50",
        symbols: &["NIFTYALPHA50", "CNXALPHA"],
    },
    IndexAliasFamily {
        canonical: "NIFTYHIGHBETA50",
        symbols: &["NIFTYHIGHBETA50", "CNXHIGHBETA"],
    },
    IndexAliasFamily {
        canonical: "NIFTY50VALUE20",
        symbols: &["NIFTY50VALUE20", "NV20"],
    },
    IndexAliasFamily {
        canonical: "NIFTYGROWTHSECTORS15",
        symbols: &["NIFTYGROWTHSECTORS15", "NI15"],
    },
    IndexAliasFamily {
        canonical: "NIFTY100EQUALWEIGHT",
        symbols: &["NIFTY100EQUALWEIGHT", "CNX100EQUALWEIGHT"],
    },
    IndexAliasFamily {
        canonical: "NIFTY50USD",
        symbols: &["NIFTY50USD", "CNXDEFTY"],
    },
    IndexAliasFamily {
        canonical: "NIFTY50DIVIDENDPOINTS",
        symbols: &["NIFTY50DIVIDENDPOINTS", "CNXNIFTYDIVIDEND"],
    },
    IndexAliasFamily {
        canonical: "NIFTYQUALITY30",
        symbols: &["NIFTYQUALITY30", "NSEQUALITY30"],
    },
];

pub fn nse_index_alias_family(symbol: &str) -> Option<&'static IndexAliasFamily> {
    NSE_INDEX_FAMILIES
        .iter()
        .find(|family| family.symbols.contains(&symbol))
}

pub fn build_csv_header_index(headers: &[String]) -> Vec<String> {
    headers
        .iter()
        .map(|header| normalize_csv_header(header))
        .collect()
}

pub fn normalize_csv_header(value: &str) -> String {
    value
        .trim()
        .trim_start_matches('\u{FEFF}')
        .to_uppercase()
        .chars()
        .map(|value| {
            if value.is_ascii_alphanumeric() {
                value
            } else {
                '_'
            }
        })
        .collect::<String>()
        .split('_')
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>()
        .join("_")
}

pub fn get_csv_value(row: &[String], index: usize) -> String {
    row.get(index).cloned().unwrap_or_default()
}

pub fn parse_decimal(value: &str) -> f64 {
    value.replace(',', "").parse::<f64>().unwrap_or(0.0)
}

pub fn validate_index_ohlc(p: [f64; 4]) -> Result<(), String> {
    if p.iter()
        .any(|v| !v.is_finite() || *v <= 0.0 || *v > 1_000_000_000.0)
    {
        return Err("Prices must be positive, finite and representable".into());
    }
    let [o, h, l, c] = p;
    if h < o.max(c).max(l) || l > o.min(c).min(h) {
        return Err("Invalid OHLC relationships".into());
    }
    Ok(())
}

pub fn normalize_trade_date_value(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    if parse_trade_date(trimmed).is_ok() {
        return Some(trimmed.to_string());
    }
    if let Some((date_part, _)) = trimmed.split_once('T') {
        if parse_trade_date(date_part).is_ok() {
            return Some(date_part.to_string());
        }
    }

    for format in [
        "%d-%b-%Y",
        "%d-%b-%y",
        "%d-%m-%Y",
        "%d/%m/%Y",
        "%-d/%-m/%Y",
        "%d.%m.%Y",
    ] {
        if let Ok(parsed) = NaiveDate::parse_from_str(trimmed, format) {
            // `%Y` also accepts a two-digit year, so an archive row like
            // `13-Jul-20` parses as year 20 AD. Reject an implausible year and
            // let the `%d-%b-%y` branch resolve the real century.
            if parsed.year() < 1900 {
                continue;
            }
            return Some(parsed.format("%Y-%m-%d").to_string());
        }
    }

    None
}

pub fn normalize_index_key(name: &str) -> String {
    name.trim()
        .to_uppercase()
        .chars()
        .filter(|value| value.is_ascii_alphanumeric())
        .collect()
}

/// Normalize Indian index name aliases to canonical chart symbols.
pub fn map_index_symbol(name: &str) -> String {
    let normalized = normalize_index_key(name);
    if let Some(family) = nse_index_alias_family(&normalized) {
        return family.canonical.to_string();
    }
    match normalized.as_str() {
        "NIFTY50" | "SPCNXNIFTY" | "CNXNIFTY" | "NSENIFTY" => "NIFTY".to_string(),
        "NIFTYBANK" | "BANKNIFTY" | "CNXBANK" => "BANKNIFTY".to_string(),
        "NIFTYFINSERVICE" | "NIFTYFINANCIALSERVICE" | "NIFTYFINANCIALSERVICES" => {
            "FINNIFTY".to_string()
        }
        "NIFTYNEXT50" => "NIFTYNEXT50".to_string(),
        "NIFTYMIDCAPSELECT" => "MIDCPNIFTY".to_string(),
        "NIFTYMIDCAP50" => "MIDCAP50".to_string(),
        "NIFTYSMALLCAP100" => "SMALLCAP100".to_string(),
        "NIFTY100" => "NIFTY100".to_string(),
        "NIFTY200" => "NIFTY200".to_string(),
        "NIFTY500" => "NIFTY500".to_string(),
        "BSESENSEX" | "SENSEX" | "SPBSESENSEX" => "SENSEX".to_string(),
        "BSEBANKEX" | "BANKEX" => "BANKEX".to_string(),
        "BSESENSEX50" | "SENSEX50" => "SENSEX50".to_string(),
        "BSESENSEXNEXT50" | "SENSEXNEXT50" => "SENSEXNEXT50".to_string(),
        other => other.to_string(),
    }
}

pub fn is_missing_index_value(value: &str) -> bool {
    matches!(
        value.trim().to_uppercase().as_str(),
        "" | "-" | "NA" | "N/A" | "NULL"
    )
}
