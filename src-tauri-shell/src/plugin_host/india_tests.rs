//! The plugin host with the built-in India plugins in it.
use super::*;
#[cfg(feature = "plugin-india-ca")]
use eod_core::plugin_host::database_hooks::DatabaseHooks;
#[cfg(feature = "plugin-india-ca")]
use eod_core::plugin_host::market_rules::NamedSeries;
#[cfg(feature = "plugin-india-bhavcopy")]
use eod_plugin_sdk::v1::{PreImportContext, PreImportDecision};
use rusqlite::Connection;
#[cfg(feature = "plugin-india-bhavcopy")]
use std::collections::HashSet;

#[cfg(feature = "plugin-india-bhavcopy")]
#[test]
fn p4b5_degraded_admission_cannot_be_skipped() {
    let registry = BackendPluginRegistry::new();
    crate::india_plugins::register_builtin_plugins_into(&registry).unwrap();
    let (sender, receiver) = std::sync::mpsc::channel();
    registry.on_degradation(move |id| sender.send(id.to_owned()).unwrap());
    registry.mark_degraded("india-bhavcopy");
    assert_eq!(receiver.try_recv().unwrap(), "india-bhavcopy");
    let mut ctx = PreImportContext {
        exchange: "NSE".into(),
        headers: vec!["SYMBOL".into(), "SctySrs".into()],
        sample_symbols: vec!["ABC".into()],
        source_file: None,
        ..Default::default()
    };
    assert!(matches!(
        registry.evaluate_pre_import(&ctx).unwrap(),
        PreImportDecision::Reject { .. }
    ));
    ctx.exchange = "NSE_INDEX".into();
    ctx.sample_symbols = vec!["NIFTY".into()];
    assert!(matches!(
        registry.evaluate_pre_import(&ctx).unwrap(),
        PreImportDecision::Reject { .. }
    ));
    ctx.exchange = "NASDAQ".into();
    assert_eq!(
        registry.evaluate_pre_import(&ctx).unwrap(),
        PreImportDecision::Allow
    );
    assert!(registry
        .menu_contributions(&HashSet::new())
        .iter()
        .all(|item| !item.id.contains("bhavcopy")));
}

#[cfg(feature = "plugin-india-bhavcopy")]
#[test]
fn the_india_rules_cover_the_indian_exchanges_only() {
    let registry = BackendPluginRegistry::new();
    crate::india_plugins::register_builtin_plugins_into(&registry).unwrap();
    let hooks = registry.daily_bar_hooks();
    assert_eq!(hooks.len(), 1);
    for exchange in ["NSE", "BSE", "NSE_INDEX", "BSE_INDEX"] {
        assert!((hooks[0].owns_exchange)(exchange), "{exchange}");
    }
    for exchange in ["NASDAQ", "NYSE", "LSE", ""] {
        assert!(!(hooks[0].owns_exchange)(exchange), "{exchange}");
    }
}

#[cfg(feature = "plugin-india-ca")]
#[test]
fn hooks_are_registered_once_and_their_error_reaches_the_caller() {
    let registry = BackendPluginRegistry::new();
    crate::india_plugins::register_builtin_plugins_into(&registry).unwrap();
    assert!(registry
        .register_database_hooks("india-ca", DatabaseHooks::default())
        .is_err());
    // Without any table the first repair fails, and so must the open.
    let connection = Connection::open_in_memory().unwrap();
    assert!(registry.run_after_migrations(&connection).is_err());
}

#[cfg(feature = "plugin-india-bhavcopy")]
#[test]
fn a_saved_calendar_is_offered_only_for_a_database_that_has_its_tables() {
    let registry = BackendPluginRegistry::new();
    crate::india_plugins::register_builtin_plugins_into(&registry).unwrap();
    let connection = Connection::open_in_memory().unwrap();
    assert!(registry.saved_calendars(&connection).is_empty());
    connection
        .execute_batch(
            "CREATE TABLE market_holidays (date TEXT, name TEXT, source TEXT);
             INSERT INTO market_holidays VALUES ('2026-03-03', 'Holi', 'USER');",
        )
        .unwrap();
    let calendars = registry.saved_calendars(&connection);
    assert_eq!(calendars.len(), 1);
    let name = |exchange, date| (calendars[0].holiday_name)(&connection, exchange, date);
    assert_eq!(name("NSE", "2026-03-03").unwrap().as_deref(), Some("Holi"));
    assert_eq!(name("NSE", "2026-03-04").unwrap(), None);
    assert_eq!(name("NASDAQ", "2026-03-03").unwrap(), None);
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
