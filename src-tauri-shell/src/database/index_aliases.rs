//! Index names are source identifiers, not separate economic histories.
//! Explicit equivalences only; never infer identity from a prefix or price.
//! Core delegates index alias lookup through each exchange's registered
//! `SymbolResolutionProvider` plugin.

#[allow(unused_imports)]
pub(crate) use eod_plugin_sdk::v1::IndexAliasFamilyV1 as IndexAliasFamily;

pub(crate) fn resolve_index_alias_family(exchange: &str, symbol: &str) -> Option<IndexAliasFamily> {
    crate::india_plugins::register_builtin_plugins();
    let plugin = crate::plugin_host::global_registry().symbol_resolution_plugin(exchange)?;
    plugin
        .symbol_resolver()?
        .resolve_index_alias_family(exchange, symbol)
}

pub(crate) fn nse_index_alias_family(symbol: &str) -> Option<IndexAliasFamily> {
    resolve_index_alias_family("NSE_INDEX", symbol)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn index_alias_registry_has_unique_explicit_names() {
        use std::collections::HashSet;
        let mut seen = HashSet::new();
        for family in eod_plugin_india_ca::index_aliases::NSE_INDEX_FAMILIES {
            assert!(family.symbols.contains(&family.canonical));
            for symbol in family.symbols {
                assert!(seen.insert(symbol), "ambiguous alias: {symbol}");
                assert_eq!(
                    resolve_index_alias_family("NSE_INDEX", symbol)
                        .unwrap()
                        .canonical,
                    family.canonical
                );
                assert_eq!(
                    nse_index_alias_family(symbol).unwrap().canonical,
                    family.canonical
                );
            }
        }
        for unrelated in [
            "NIFTY50TR",
            "NIFTY50PR1XINVERSE",
            "CNXUNKNOWN",
            "NIFTYBEES",
            "SENSEX",
        ] {
            assert!(nse_index_alias_family(unrelated).is_none());
        }
        assert!(resolve_index_alias_family("US_INDEX", "NIFTY50").is_none());
        assert!(resolve_index_alias_family("CRYPTO_INDEX", "NIFTY50").is_none());
    }

    #[cfg(not(feature = "plugin-india-ca"))]
    #[test]
    fn index_alias_registry_returns_none_without_exchange_provider() {
        assert!(resolve_index_alias_family("NSE_INDEX", "NIFTY50").is_none());
    }
}
