//! The NSE index recovery of the Bhavcopy plugin. Its tests here run it with the price store.
#[cfg(test)]
pub(super) use eod_plugin_india_bhavcopy::index_fallback::existing_rows;
pub(super) use eod_plugin_india_bhavcopy::index_fallback::{
    guard_additive, save_evidence, stage_fallback, SUPPORTED,
};

#[cfg(test)]
mod tests;
