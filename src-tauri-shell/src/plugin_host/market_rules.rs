//! What the plugins say of the exchanges they know (`MarketRulesV1`).
//!
//! The Core asks here instead of knowing a market by name. An exchange that no plugin
//! knows has no rule, and the Core then assumes nothing of it. These are fixed facts, so
//! a plugin that stopped working in this session keeps them: a list must not change then.

use super::BackendPluginRegistry;
use eod_plugin_sdk::v1::{MarketRulesV1, SeriesChoiceV1};

/// The choice of series that a name stands for, and the exchange it is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct NamedSeries {
    pub exchange: &'static str,
    pub series: &'static [&'static str],
}

impl BackendPluginRegistry {
    /// The first plugin that answers wins, in registration order.
    fn first_market_rule<T>(&self, pick: impl Fn(&MarketRulesV1) -> Option<T>) -> Option<T> {
        self.read_state().market_rules.iter().find_map(pick)
    }

    fn rule_of<T>(&self, exchange: &str, pick: impl Fn(&MarketRulesV1) -> Option<T>) -> Option<T> {
        self.first_market_rule(|rules| {
            if rules.exchange.eq_ignore_ascii_case(exchange) {
                pick(rules)
            } else {
                None
            }
        })
    }

    fn named_series(
        &self,
        name: &str,
        choices: impl Fn(&MarketRulesV1) -> &'static [SeriesChoiceV1],
    ) -> Option<NamedSeries> {
        self.first_market_rule(|rules| {
            let choice = choices(rules).iter().find(|one| one.name == name)?;
            Some(NamedSeries {
                exchange: rules.exchange,
                series: choice.series,
            })
        })
    }

    /// The series of an instrument that a price import creates on `exchange`.
    pub(crate) fn import_series(&self, exchange: &str) -> Option<&'static str> {
        self.rule_of(exchange, |rules| rules.import_series)
    }

    /// The choice of series behind the name of a filter, such as `nseEquity`.
    pub(crate) fn series_filter(&self, name: &str) -> Option<NamedSeries> {
        self.named_series(name, |rules| rules.series_filters)
    }

    /// The filter of a market snapshot that asked for none. `ALL` takes the first one
    /// there is, since a search takes only one named choice.
    pub(crate) fn snapshot_series_filter(&self, exchange: &str) -> Option<&'static str> {
        if exchange == "ALL" {
            self.first_market_rule(|rules| rules.snapshot_series_filter)
        } else {
            self.rule_of(exchange, |rules| rules.snapshot_series_filter)
        }
    }

    /// What the targets of a scan stand for that are given by a name, such as `activeNseEq`.
    pub(crate) fn scan_universe(&self, name: &str) -> Option<NamedSeries> {
        self.named_series(name, |rules| rules.scan_universes)
    }

    pub(crate) fn scan_universe_names(&self) -> Vec<&'static str> {
        self.read_state()
            .market_rules
            .iter()
            .flat_map(|rules| rules.scan_universes)
            .map(|choice| choice.name)
            .collect()
    }

    /// The mark at the end of a symbol with settlement prices, where an exchange has them.
    pub(crate) fn settlement_suffix(&self, exchange: &str) -> Option<char> {
        self.rule_of(exchange, |rules| rules.settlement_suffix)
    }

    /// Why a share of this exchange is not sold short for longer than a day, if it is not.
    pub(crate) fn daily_short_refusal(&self, exchange: &str) -> Option<&'static str> {
        self.rule_of(exchange, |rules| rules.daily_short_refusal)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use eod_plugin_sdk::v1::{
        EodBackendPlugin, HostContext, PluginManifestV1, PluginResult, HOST_API_VERSION_V1,
    };
    use serde_json::Value;
    use std::sync::Arc;

    const OTHER_MARKET_RULES: &[MarketRulesV1] = &[MarketRulesV1 {
        import_series: Some("COMMON"),
        series_filters: &[SeriesChoiceV1 {
            name: "usShares",
            series: &["COMMON", "ADR"],
        }],
        snapshot_series_filter: Some("usShares"),
        scan_universes: &[SeriesChoiceV1 {
            name: "activeNasdaqAdr",
            series: &["ADR"],
        }],
        ..MarketRulesV1::new("NASDAQ")
    }];

    struct OtherMarketPlugin(PluginManifestV1);

    impl EodBackendPlugin for OtherMarketPlugin {
        fn manifest(&self) -> &PluginManifestV1 {
            &self.0
        }

        fn handle_command(
            &self,
            _ctx: &HostContext<'_>,
            _action: &str,
            _payload: Value,
        ) -> PluginResult<Value> {
            panic!("this plugin stops working")
        }

        fn market_rules(&self) -> &[MarketRulesV1] {
            OTHER_MARKET_RULES
        }
    }

    fn other_market() -> BackendPluginRegistry {
        let registry = BackendPluginRegistry::new();
        registry
            .register_plugin(Arc::new(OtherMarketPlugin(PluginManifestV1 {
                id: "other-market",
                name: "Other Market",
                version: "1.0.0",
                host_api: HOST_API_VERSION_V1,
                menus: vec![],
                managed_db_dirs: vec![],
                protected_settings: vec![],
                mutating_actions: vec![],
            })))
            .unwrap();
        registry
    }

    #[test]
    fn without_a_plugin_no_exchange_has_a_rule() {
        let registry = BackendPluginRegistry::new();
        for exchange in ["NSE", "BSE", "NASDAQ", "ALL", ""] {
            assert_eq!(registry.import_series(exchange), None, "{exchange}");
            assert_eq!(
                registry.snapshot_series_filter(exchange),
                None,
                "{exchange}"
            );
            assert_eq!(registry.settlement_suffix(exchange), None, "{exchange}");
            assert_eq!(registry.daily_short_refusal(exchange), None, "{exchange}");
        }
        assert_eq!(registry.series_filter("nseEquity"), None);
        assert_eq!(registry.scan_universe("activeNseEq"), None);
        assert!(registry.scan_universe_names().is_empty());
    }

    #[test]
    fn another_market_brings_its_own_rules_and_keeps_them_after_its_plugin_stopped() {
        let registry = other_market();
        for stopped in [false, true] {
            if stopped {
                let _ = registry.dispatch_command(
                    "other-market",
                    &HostContext::new(),
                    "stop",
                    Value::Null,
                );
                assert!(registry.is_degraded("other-market"));
            }
            assert_eq!(registry.import_series("nasdaq"), Some("COMMON"));
            assert_eq!(registry.import_series("NSE"), None);
            assert_eq!(
                registry.series_filter("usShares"),
                Some(NamedSeries {
                    exchange: "NASDAQ",
                    series: &["COMMON", "ADR"],
                })
            );
            assert_eq!(registry.snapshot_series_filter("NASDAQ"), Some("usShares"));
            assert_eq!(registry.snapshot_series_filter("ALL"), Some("usShares"));
            assert_eq!(registry.snapshot_series_filter("NSE"), None);
            assert_eq!(registry.scan_universe_names(), ["activeNasdaqAdr"]);
            assert_eq!(
                registry.scan_universe("activeNasdaqAdr"),
                Some(NamedSeries {
                    exchange: "NASDAQ",
                    series: &["ADR"],
                })
            );
            // A rule that it did not give does not exist.
            assert_eq!(registry.settlement_suffix("NASDAQ"), None);
            assert_eq!(registry.daily_short_refusal("NASDAQ"), None);
        }
    }

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn the_india_rules_are_those_the_core_had() {
        let registry = BackendPluginRegistry::new();
        crate::india_plugins::register_builtin_plugins_into(&registry).unwrap();
        assert_eq!(
            registry
                .runtime_capabilities("debug", "system")
                .offered_exchanges,
            ["NSE", "BSE"]
        );
        assert_eq!(registry.import_series("NSE"), Some("EQ"));
        for exchange in ["BSE", "NSE_INDEX", "BSE_INDEX", "NASDAQ"] {
            assert_eq!(registry.import_series(exchange), None, "{exchange}");
            assert_eq!(
                registry.snapshot_series_filter(exchange),
                None,
                "{exchange}"
            );
        }
        assert_eq!(registry.snapshot_series_filter("NSE"), Some("nseEquity"));
        assert_eq!(registry.snapshot_series_filter("ALL"), Some("nseEquity"));
        assert_eq!(registry.scan_universe_names(), ["activeNseEq", "activeBse"]);
        const UNIVERSES: [(&str, &str, &[&str]); 2] =
            [("activeNseEq", "NSE", &["EQ"]), ("activeBse", "BSE", &[])];
        for (name, exchange, series) in UNIVERSES {
            assert_eq!(
                registry.scan_universe(name),
                Some(NamedSeries { exchange, series }),
                "{name}"
            );
        }
        for (exchange, suffix, refused) in [
            ("NSE", None, true),
            ("bse", Some('#'), true),
            ("NSE_INDEX", None, false),
            ("BSE_INDEX", None, false),
            ("NASDAQ", None, false),
        ] {
            assert_eq!(registry.settlement_suffix(exchange), suffix, "{exchange}");
            assert_eq!(
                registry.daily_short_refusal(exchange),
                refused.then_some(
                    "Daily shorting of NSE/BSE cash equities is blocked by default. \
                     Use an intraday timeframe or explicitly acknowledge theoretical/F&O \
                     proxy shorting."
                ),
                "{exchange}"
            );
        }
        const FILTERS: [(&str, &[&str]); 4] = [
            ("nseEquity", &["EQ", "BE", "BZ", "SM", "ST", "SZ"]),
            ("nseEq", &["EQ"]),
            ("nseEqTradeForTrade", &["EQ", "BE", "BZ"]),
            ("nseSme", &["SM", "ST", "SZ"]),
        ];
        for (name, series) in FILTERS {
            assert_eq!(
                registry.series_filter(name),
                Some(NamedSeries {
                    exchange: "NSE",
                    series
                }),
                "{name}"
            );
        }
    }
}
