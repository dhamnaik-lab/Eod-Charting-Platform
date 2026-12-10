//! Compatibility shim re-exporting the promoted Core EOD write journal.
//!
//! New Core callers should import `crate::database::eod_write_journal` directly.
pub use crate::database::eod_write_journal::*;
#[allow(unused_imports)]
pub(crate) use crate::database::eod_write_journal::{
    check_recovery_sqlite_binding, has_pending_sessions,
};
