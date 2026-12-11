use super::*;

fn guard_index_previous_close(rows: Vec<PriceRow>) -> Vec<PriceRow> {
    guard_previous_close("NSE_INDEX", "NIFTY", rows)
}

mod tests;
