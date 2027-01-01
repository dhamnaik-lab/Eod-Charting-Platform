//! What the series codes of NSE mean: which are shares, and which one a plain import gets.

use eod_plugin_sdk::v1::{MarketRulesV1, SeriesChoiceV1};

pub const MARKET_RULES: &[MarketRulesV1] = &[MarketRulesV1 {
    import_series: Some("EQ"),
    series_filters: &[
        SeriesChoiceV1 {
            name: "nseEquity",
            series: &["EQ", "BE", "BZ", "SM", "ST", "SZ"],
        },
        SeriesChoiceV1 {
            name: "nseEq",
            series: &["EQ"],
        },
        SeriesChoiceV1 {
            name: "nseEqTradeForTrade",
            series: &["EQ", "BE", "BZ"],
        },
        SeriesChoiceV1 {
            name: "nseSme",
            series: &["SM", "ST", "SZ"],
        },
    ],
    snapshot_series_filter: Some("nseEquity"),
    ..MarketRulesV1::new("NSE")
}];
