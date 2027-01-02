//! Names and dates from outside, checked and put in one form.
use super::AppResult;

pub fn normalize_symbol(value: &str) -> AppResult<String> {
    let normalized = value.trim().to_uppercase();
    if normalized.is_empty() {
        return Err("Symbol is required.".to_string());
    }
    Ok(normalized)
}

pub fn normalize_exchange(value: &str) -> AppResult<String> {
    let normalized = value.trim().to_uppercase();
    if normalized.is_empty() {
        return Err("Exchange is required.".to_string());
    }
    Ok(normalized)
}

pub fn normalize_trade_date(value: &str) -> AppResult<String> {
    let normalized = value.trim();
    if normalized.len() != 10 {
        return Err(format!("Invalid trade date: {value}"));
    }
    Ok(normalized.to_string())
}
