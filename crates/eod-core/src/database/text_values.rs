//! Names and dates from outside, checked and put in one form.
use super::{AppResult, IdentityHistoryRow};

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

pub fn map_identity_history_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<IdentityHistoryRow> {
    Ok(IdentityHistoryRow {
        id: row.get(0)?,
        exchange: row.get(1)?,
        isin: row.get(2)?,
        current_symbol: row.get(3)?,
        current_name: row.get(4)?,
        old_symbol: row.get(5)?,
        old_name: row.get(6)?,
        new_symbol: row.get(7)?,
        new_name: row.get(8)?,
        effective_date: row.get(9)?,
        change_type: row.get(10)?,
    })
}

pub fn question_marks(count: usize) -> String {
    std::iter::repeat_n("?", count.max(1))
        .collect::<Vec<_>>()
        .join(", ")
}

pub fn round_price(value: f64) -> f64 {
    (value * 10000.0).round() / 10000.0
}

pub fn trim_numeric_string(value: f64) -> String {
    let mut text = format!("{value:.6}");
    while text.contains('.') && text.ends_with('0') {
        text.pop();
    }
    if text.ends_with('.') {
        text.pop();
    }
    text
}

pub fn normalize_optional_trade_date(value: Option<&str>) -> AppResult<Option<String>> {
    match value {
        Some(raw) if !raw.trim().is_empty() => Ok(Some(normalize_trade_date(raw)?)),
        _ => Ok(None),
    }
}

pub fn normalize_optional_text(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|raw| !raw.is_empty())
        .map(|raw| raw.to_string())
}
