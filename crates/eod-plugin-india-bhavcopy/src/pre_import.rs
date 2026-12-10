//! India `PreImportHook` guards for NSE series-bearing files and NIFTY historical index CSVs.

use crate::helpers::map_index_symbol;
use eod_plugin_sdk::v1::{PluginResult, PreImportContext, PreImportDecision, PreImportHook};

pub const NSE_SERIES_REJECTION_REASON: &str = "NSE series-bearing files require Bhavcopy security admission. Use Bhavcopy Date Range; generic Manual Import cannot preserve the security identity.";

pub const NIFTY_REVIEW_REQUIRED_REASON: &str = "NIFTY CSV imports require Historical Review and official verification. Existing bars cannot be overwritten through this route.";

/// Plugin-owned `PreImportHook` enforcing NSE series admission and NIFTY history review gates.
#[derive(Clone, Copy, Debug, Default)]
pub struct IndiaPreImportHook;

impl IndiaPreImportHook {
    pub fn evaluate_nse_series(&self, ctx: &PreImportContext) -> PreImportDecision {
        if !ctx.exchange.trim().eq_ignore_ascii_case("NSE") {
            return PreImportDecision::Allow;
        }
        let has_series_header = ctx.headers.iter().any(|header| {
            matches!(
                normalize_header(header.trim_matches('"')).as_str(),
                "series" | "sctysrs" | "securityseries"
            )
        });
        if has_series_header {
            PreImportDecision::Reject {
                reason: NSE_SERIES_REJECTION_REASON.to_string(),
            }
        } else {
            PreImportDecision::Allow
        }
    }

    pub fn evaluate_nifty_review(&self, ctx: &PreImportContext) -> PreImportDecision {
        let has_index_name_header = ctx
            .headers
            .iter()
            .any(|header| normalize_header(header) == "indexname");
        if !(has_index_name_header || ctx.exchange.trim().eq_ignore_ascii_case("NSE_INDEX")) {
            return PreImportDecision::Allow;
        }
        if ctx
            .sample_symbols
            .iter()
            .any(|symbol| map_index_symbol(symbol) == "NIFTY")
        {
            PreImportDecision::RequireReview {
                reason: NIFTY_REVIEW_REQUIRED_REASON.to_string(),
            }
        } else {
            PreImportDecision::Allow
        }
    }
}

impl PreImportHook for IndiaPreImportHook {
    fn evaluate_import(&self, ctx: &PreImportContext) -> PluginResult<PreImportDecision> {
        let series_decision = self.evaluate_nse_series(ctx);
        if matches!(series_decision, PreImportDecision::Reject { .. }) {
            return Ok(series_decision);
        }
        Ok(self.evaluate_nifty_review(ctx))
    }
}

fn normalize_header(value: &str) -> String {
    value
        .to_lowercase()
        .chars()
        .filter(|ch| ch.is_ascii_alphabetic())
        .collect()
}
