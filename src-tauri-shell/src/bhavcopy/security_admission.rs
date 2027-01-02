//! Tests of the security check of the Bhavcopy plugin, with the price store of the app.
pub(crate) use eod_plugin_india_bhavcopy::security_admission::{
    admit, filter_files, require_replay_safe, Admission,
};

mod tests;
