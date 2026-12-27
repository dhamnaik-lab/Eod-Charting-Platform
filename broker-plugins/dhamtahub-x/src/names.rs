//! Which name of DhamTaHub-X is which symbol of the app.
//!
//! A request to DhamTaHub-X has only a name, such as `RELIANCE`, and no
//! exchange. When several have the same name, it takes the index before the
//! share, and NSE before BSE. So the app's symbol is known here only when that
//! very name leads to it. Otherwise the prices of another one would come:
//! `BSE:RELIANCE` would get those of NSE, and the share `NSE:INFRA` those of an
//! index of BSE.

use std::collections::{HashMap, HashSet};

use eod_broker_kit::broker::BrokerSymbolV1;
use serde::Deserialize;

/// One line of `/v1/symbols`.
#[derive(Deserialize)]
pub struct Listed {
    /// The name in a request. Everything but letters and digits is a hyphen
    /// in it: `M-M`.
    pub symbol: String,
    #[serde(default)]
    pub exchange: String,
    /// The broker's own name: `M&M`.
    #[serde(default)]
    pub underlying: String,
}

/// The app's symbols, and the name of each in a request.
pub struct Names(HashMap<(String, String), Option<String>>);

impl Names {
    /// Both lists have to be asked for **without an exchange**. Then each name
    /// is in a list once, with the exchange that DhamTaHub-X takes for it.
    pub fn new(indices: Vec<Listed>, shares: Vec<Listed>) -> Self {
        let taken: HashSet<_> = indices.iter().map(|index| index.symbol.clone()).collect();
        let indices = indices.into_iter().map(|index| {
            // The app writes the names of indices without spaces: NIFTYIT.
            let letters = index.underlying.chars();
            let symbol: String = letters.filter(|c| c.is_alphanumeric()).collect();
            ((format!("{}_INDEX", index.exchange), symbol), index.symbol)
        });
        let shares = shares
            .into_iter()
            .filter(|share| !taken.contains(&share.symbol))
            .map(|share| ((share.exchange, share.underlying), share.symbol));
        let mut names = HashMap::new();
        for (key, name) in indices.chain(shares).filter(|(key, _)| !key.1.is_empty()) {
            names
                .entry(key)
                // Two that cannot be told apart: none of them is known.
                .and_modify(|other| *other = None)
                .or_insert(Some(name));
        }
        Self(names)
    }

    pub fn find(&self, symbol: &BrokerSymbolV1) -> Option<&str> {
        self.0
            .get(&(symbol.exchange.clone(), symbol.symbol.clone()))?
            .as_deref()
    }
}

#[cfg(test)]
mod tests {
    use super::{Listed, Names};
    use eod_broker_kit::broker::BrokerSymbolV1;

    fn listed(symbol: &str, exchange: &str, underlying: &str) -> Listed {
        Listed {
            symbol: symbol.to_string(),
            exchange: exchange.to_string(),
            underlying: underlying.to_string(),
        }
    }

    #[test]
    fn only_a_name_that_leads_to_the_very_symbol_counts() {
        let names = Names::new(
            vec![
                listed("NIFTY", "NSE", "NIFTY"),
                listed("NIFTY-IT", "NSE", "NIFTY IT"),
                listed("INFRA", "BSE", "INFRA"),
                listed("SAME-1", "NSE", "SAME 1"),
                listed("SAME1", "NSE", "SAME1"),
            ],
            vec![
                listed("RELIANCE", "NSE", "RELIANCE"),
                listed("M-M", "NSE", "M&M"),
                listed("ONLYBSE", "BSE", "ONLYBSE"),
                listed("INFRA", "NSE", "INFRA"),
                listed("NOBODY", "NSE", ""),
            ],
        );
        for (exchange, symbol, name) in [
            ("NSE", "RELIANCE", Some("RELIANCE")),
            ("NSE", "M&M", Some("M-M")),
            ("NSE_INDEX", "NIFTY", Some("NIFTY")),
            ("NSE_INDEX", "NIFTYIT", Some("NIFTY-IT")),
            ("BSE_INDEX", "INFRA", Some("INFRA")),
            ("BSE", "ONLYBSE", Some("ONLYBSE")),
            // DhamTaHub-X would give the one on NSE.
            ("BSE", "RELIANCE", None),
            // DhamTaHub-X would give the index.
            ("NSE", "INFRA", None),
            ("NSE", "NIFTY", None),
            // Its name in a request, and not the symbol.
            ("NSE", "M-M", None),
            ("NSE", "reliance", None),
            ("NSE_INDEX", "SAME1", None),
            ("NSE_INDEX", "NIFTY IT", None),
            ("NSE", "", None),
        ] {
            let asked = BrokerSymbolV1 {
                exchange: exchange.to_string(),
                symbol: symbol.to_string(),
            };
            assert_eq!(names.find(&asked), name, "{exchange}:{symbol}");
        }
    }
}
