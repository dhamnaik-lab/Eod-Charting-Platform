use super::*;
#[cfg(feature = "plugin-india-bhavcopy")]
use crate::database::binary_eod::date_to_u32;
use crate::database::binary_eod::{BinaryEodFile, EodRecord};
use crate::database::{EodRow, PriceRow, PriceStorageMode};
use rusqlite::Connection;
use std::path::Path;

fn guard_index_previous_close(rows: Vec<PriceRow>) -> Vec<PriceRow> {
    guard_previous_close("NSE_INDEX", "NIFTY", rows)
}

mod tests;
