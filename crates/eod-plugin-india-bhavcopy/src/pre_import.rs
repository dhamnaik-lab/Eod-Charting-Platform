//! India `PreImportHook` guards for NSE series-bearing files and NIFTY historical index CSVs.

use crate::helpers::map_index_symbol;
use eod_plugin_sdk::v1::{PluginResult, PreImportContext, PreImportDecision, PreImportHook};

use std::collections::HashSet;

pub const NSE_SERIES_REJECTION_REASON: &str = "NSE series-bearing files require Bhavcopy security admission. Use Bhavcopy Date Range; generic Manual Import cannot preserve the security identity.";

pub const NIFTY_REVIEW_REQUIRED_REASON: &str = "NIFTY CSV imports require Historical Review and official verification. Existing bars cannot be overwritten through this route.";

/// Plugin-owned `PreImportHook` enforcing NSE series admission and NIFTY history review gates.
#[derive(Clone, Copy, Debug, Default)]
pub struct IndiaPreImportHook;

/// Detect whether selected file paths appear to originate from NSE, BSE, or both folders.
pub fn detect_india_source_exchange_hint(file_paths: &[String]) -> Option<&'static str> {
    let mut hints = HashSet::<&'static str>::new();
    for file_path in file_paths {
        let normalized = file_path.replace('\\', "/").to_uppercase();
        if normalized.contains("/BSE/") {
            hints.insert("BSE");
        }
        if normalized.contains("/NSE/") {
            hints.insert("NSE");
        }
    }
    if hints.len() == 1 {
        hints.into_iter().next()
    } else if hints.len() > 1 {
        Some("MIXED")
    } else {
        None
    }
}

impl IndiaPreImportHook {
    pub fn evaluate_path_mismatch(&self, ctx: &PreImportContext) -> PreImportDecision {
        let target_exchange = ctx.exchange.trim();
        if ctx.allow_exchange_mismatch || target_exchange.eq_ignore_ascii_case("OTHER") {
            return PreImportDecision::Allow;
        }
        let paths: &[String] = if !ctx.batch_source_files.is_empty() {
            ctx.batch_source_files.as_slice()
        } else if let Some(path) = ctx.source_file.as_ref() {
            std::slice::from_ref(path)
        } else {
            return PreImportDecision::Allow;
        };
        if let Some(source_exchange) = detect_india_source_exchange_hint(paths) {
            if !source_exchange.eq_ignore_ascii_case(target_exchange) {
                return PreImportDecision::Reject {
                    reason: format!(
                        "Manual Import exchange mismatch: selected files appear to come from {}, but target Exchange is {}. Confirm the mismatch in the import dialog before continuing.",
                        source_exchange, target_exchange
                    ),
                };
            }
        }
        PreImportDecision::Allow
    }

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
        let path_decision = self.evaluate_path_mismatch(ctx);
        if matches!(path_decision, PreImportDecision::Reject { .. }) {
            return Ok(path_decision);
        }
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
