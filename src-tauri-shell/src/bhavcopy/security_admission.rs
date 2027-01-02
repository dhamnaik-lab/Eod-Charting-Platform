//! The security check of the Bhavcopy plugin. Its tests here run it with the price store.
pub(crate) use eod_plugin_india_bhavcopy::security_admission::{
    admit, filter_files, require_replay_safe, Admission, AdmissionReport,
};

#[cfg(test)]
mod tests;
