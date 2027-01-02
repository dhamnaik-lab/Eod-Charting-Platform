//! What the Core must not assume of NSE and BSE: what their series codes mean, the mark of
//! a settlement price, and that a share cannot be sold short overnight.

use eod_plugin_sdk::v1::{MarketRulesV1, SeriesChoiceV1};

const DAILY_SHORT_REFUSAL: &str = "Daily shorting of NSE/BSE cash equities is blocked by default. \
     Use an intraday timeframe or explicitly acknowledge theoretical/F&O proxy shorting.";

pub const MARKET_RULES: &[MarketRulesV1] = &[
    MarketRulesV1 {
        offered: true,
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
        // Narrower than `nseEquity` on purpose: a saved scan keeps its targets.
        scan_universes: &[SeriesChoiceV1 {
            name: "activeNseEq",
            series: &["EQ"],
        }],
        daily_short_refusal: Some(DAILY_SHORT_REFUSAL),
        ..MarketRulesV1::new("NSE")
    },
    MarketRulesV1 {
        offered: true,
        scan_universes: &[SeriesChoiceV1 {
            name: "activeBse",
            series: &[],
        }],
        settlement_suffix: Some('#'),
        daily_short_refusal: Some(DAILY_SHORT_REFUSAL),
        ..MarketRulesV1::new("BSE")
    },
];
