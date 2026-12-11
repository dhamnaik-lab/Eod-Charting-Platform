//! Pure BSE 6-digit security-code classification and bar-conflict validation.
//!
//! Legacy numeric BSE files are joined only through a saved, unambiguous security code.
//! No company-name matching, inferred tickers, identity writes, or file rewrites.

/// Borrowed snapshot of one EOD price bar used for pure BSE security-code conflict validation.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BseCodeBarSnapshot<'a> {
    pub symbol: &'a str,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: i128,
    pub open_interest: i128,
}

/// Return `true` when `symbol` is an exact 6-digit ASCII BSE security code.
pub fn is_security_code(symbol: &str) -> bool {
    symbol.len() == 6 && symbol.bytes().all(|b| b.is_ascii_digit())
}

/// Fail closed when a legacy 6-digit BSE security-code bar conflicts with another bar for the
/// same trade date on a named BSE instrument.
pub fn validate_bse_code_bar_conflicts(
    exchange: &str,
    current_symbol: &str,
    date: &str,
    rows: &[BseCodeBarSnapshot<'_>],
) -> Result<(), String> {
    if exchange != "BSE" || is_security_code(current_symbol) {
        return Ok(());
    }
    let Some(code_row) = rows.iter().find(|r| is_security_code(r.symbol)) else {
        return Ok(());
    };
    if rows.iter().any(|r| {
        r.open != code_row.open
            || r.high != code_row.high
            || r.low != code_row.low
            || r.close != code_row.close
            || r.volume != code_row.volume
            || r.open_interest != code_row.open_interest
    }) {
        return Err(format!(
            "Conflicting BSE security-code bars for {current_symbol} on {date}; stored prices preserved. Review source history before charting."
        ));
    }
    Ok(())
}
