//! Finds the current symbol of a company from the dates of its saved renames.
//!
//! The order in which the rows were saved must not matter: an older rename that
//! arrives late may not become the current one. Two renames belong together only
//! when the new symbol of the first is the old symbol of the second, the second is
//! dated later, and no other rename of that symbol lies between them. A symbol that
//! another company uses later therefore stays apart.

use rusqlite::{params, Connection};
use std::collections::BTreeSet;

use super::eod_data::{find_instrument_record, same_chart_settlement};
use super::AppResult;

const NO_LATER_DATE: &str = "9999-12-31";

/// The identity change that is about to be saved.
pub(super) struct IdentityEvent<'a> {
    pub exchange: &'a str,
    pub isin: Option<&'a str>,
    pub old_symbol: Option<&'a str>,
    pub new_symbol: &'a str,
    pub effective_date: &'a str,
    pub action_type: &'a str,
}

/// What the saved history says about the company of an identity change.
pub(super) struct CompanyIdentity {
    pub current_symbol: String,
    /// Name after the newest name change, when that is not the change being saved.
    pub later_name: Option<String>,
    /// Date since when the company has its current symbol, as far as the history says.
    pub current_since: String,
    /// False when the company was renamed again after the change being saved.
    pub is_latest_symbol: bool,
    /// Saved rows of the company, without the change being saved.
    pub row_ids: BTreeSet<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Rename {
    date: String,
    old: String,
    new: String,
}

struct IsinRow {
    id: i64,
    symbol: String,
    date: String,
    rename: Option<Rename>,
}

/// The renames of one company in date order, and where they end.
struct Chain {
    renames: Vec<Rename>,
    end_symbol: String,
    end_date: String,
}

impl Chain {
    fn symbol_only(symbol: &str, date: &str) -> Self {
        Self {
            renames: Vec::new(),
            end_symbol: symbol.to_string(),
            end_date: date.to_string(),
        }
    }

    fn names(&self, symbol: &str) -> bool {
        self.end_symbol == symbol || self.renames.iter().any(|rename| rename.old == symbol)
    }

    /// The later one is the present one. On the same day a name change goes first,
    /// because official name lists give the present symbol.
    fn age(&self, seen: &str) -> (String, bool) {
        (
            seen.max(self.end_date.as_str()).to_string(),
            self.renames.is_empty(),
        )
    }
}

fn text(error: rusqlite::Error) -> String {
    error.to_string()
}

fn rename_of(kind: &str, date: &str, old: Option<&str>, new: Option<&str>) -> Option<Rename> {
    let (old, new) = (old?.trim(), new?.trim());
    (matches!(kind, "SYMBOL_CHANGE" | "BOTH") && !old.is_empty() && !new.is_empty() && old != new)
        .then(|| Rename {
            date: date.to_string(),
            old: old.to_string(),
            new: new.to_string(),
        })
}

/// Every saved rename from or to one symbol, oldest first; repeated rows count once.
fn renames_of_symbol(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
) -> AppResult<Vec<Rename>> {
    let mut statement = connection
        .prepare_cached(
            "SELECT DISTINCT effective_date, change_type, old_symbol, new_symbol
             FROM instrument_identity_history
             WHERE exchange = ?1 AND (old_symbol = ?2 OR new_symbol = ?2)
             ORDER BY effective_date",
        )
        .map_err(text)?;
    let rows = statement
        .query_map(params![exchange, symbol], |row| {
            Ok(rename_of(
                &row.get::<_, String>(1)?,
                &row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(2)?.as_deref(),
                row.get::<_, Option<String>>(3)?.as_deref(),
            ))
        })
        .map_err(text)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(text)?;
    let mut renames: Vec<Rename> = Vec::new();
    for rename in rows.into_iter().flatten() {
        if same_chart_settlement(exchange, &rename.old, &rename.new) && !renames.contains(&rename) {
            renames.push(rename);
        }
    }
    Ok(renames)
}

/// The rename next to a date, or none when two renames share that day.
fn only_one<'a>(mut nearest_first: impl Iterator<Item = &'a Rename>) -> Option<&'a Rename> {
    let nearest = nearest_first.next()?;
    nearest_first
        .next()
        .is_none_or(|other| other.date != nearest.date)
        .then_some(nearest)
}

/// Follow a rename back to the oldest symbol and forward to the newest one.
/// Dates must change strictly on each step, so both walks end.
fn chain_through(connection: &Connection, exchange: &str, start: Rename) -> AppResult<Chain> {
    let mut renames = vec![start];
    loop {
        let first = &renames[0];
        let known = renames_of_symbol(connection, exchange, &first.old)?;
        let previous = only_one(known.iter().rev().filter(|item| item.date < first.date))
            .filter(|item| item.new == first.old)
            .cloned();
        match previous {
            Some(previous) => renames.insert(0, previous),
            None => break,
        }
    }
    loop {
        let last = &renames[renames.len() - 1];
        let known = renames_of_symbol(connection, exchange, &last.new)?;
        let next = only_one(known.iter().filter(|item| item.date > last.date))
            .filter(|item| item.old == last.new)
            .cloned();
        match next {
            Some(next) => renames.push(next),
            None => break,
        }
    }
    let last = &renames[renames.len() - 1];
    Ok(Chain {
        end_symbol: last.new.clone(),
        end_date: last.date.clone(),
        renames,
    })
}

/// The chain that held a symbol on the day of a name change.
fn chain_at(connection: &Connection, exchange: &str, symbol: &str, date: &str) -> AppResult<Chain> {
    let known = renames_of_symbol(connection, exchange, symbol)?;
    let next = known.iter().find(|item| item.date.as_str() >= date);
    let previous = known.iter().rev().find(|item| item.date.as_str() < date);
    let mut holder = next
        .filter(|item| item.old == symbol)
        .or(previous.filter(|item| item.new == symbol))
        // Official name lists may give the present symbol with an earlier date.
        .or(next);
    if holder.is_none() && previous.is_some() && !is_active(connection, exchange, symbol)? {
        // The company left this symbol before, and no other company uses it now.
        holder = previous;
    }
    match holder {
        Some(rename) => chain_through(connection, exchange, rename.clone()),
        None => Ok(Chain::symbol_only(symbol, date)),
    }
}

fn is_active(connection: &Connection, exchange: &str, symbol: &str) -> AppResult<bool> {
    Ok(find_instrument_record(connection, symbol, exchange)?.is_some_and(|item| item.is_active))
}

/// Symbols in use today with one of these ISINs.
fn active_symbols(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    isins: &BTreeSet<String>,
) -> AppResult<BTreeSet<String>> {
    let mut statement = connection
        .prepare_cached(
            "SELECT symbol FROM instruments
             WHERE exchange = ? AND isin = ? AND COALESCE(is_active, 1) <> 0",
        )
        .map_err(text)?;
    let mut symbols = BTreeSet::new();
    for isin in isins {
        for found in statement
            .query_map(params![exchange, isin], |row| row.get::<_, String>(0))
            .map_err(text)?
        {
            symbols.insert(found.map_err(text)?);
        }
    }
    symbols.retain(|other| same_chart_settlement(exchange, symbol, other));
    Ok(symbols)
}

fn isins_of_rows(connection: &Connection, ids: &BTreeSet<i64>) -> AppResult<Vec<String>> {
    let mut statement = connection
        .prepare_cached(
            "SELECT isin FROM instrument_identity_history
             WHERE id = ? AND COALESCE(TRIM(isin), '') <> ''",
        )
        .map_err(text)?;
    let mut isins = Vec::new();
    for id in ids {
        for isin in statement.query_map([id], |row| row.get(0)).map_err(text)? {
            isins.push(isin.map_err(text)?);
        }
    }
    Ok(isins)
}

fn rows_with_isin(
    connection: &Connection,
    exchange: &str,
    symbol: &str,
    isin: &str,
) -> AppResult<Vec<IsinRow>> {
    let mut statement = connection
        .prepare_cached(
            "SELECT id, change_type, effective_date, old_symbol,
                    COALESCE(new_symbol, current_symbol, old_symbol)
             FROM instrument_identity_history
             WHERE exchange = ? AND isin = ?",
        )
        .map_err(text)?;
    let rows = statement
        .query_map(params![exchange, isin], |row| {
            let date: String = row.get(2)?;
            let old: Option<String> = row.get(3)?;
            let new: Option<String> = row.get(4)?;
            Ok(IsinRow {
                id: row.get(0)?,
                rename: rename_of(
                    &row.get::<_, String>(1)?,
                    &date,
                    old.as_deref(),
                    new.as_deref(),
                ),
                symbol: new.unwrap_or_default(),
                date,
            })
        })
        .map_err(text)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(text)?;
    Ok(rows
        .into_iter()
        .filter(|row| {
            !row.symbol.is_empty() && same_chart_settlement(exchange, symbol, &row.symbol)
        })
        .collect())
}

/// Rows of the renames, and the name changes saved while the company held each symbol.
fn rows_of_chain(
    connection: &Connection,
    exchange: &str,
    chain: &Chain,
    ids: &mut BTreeSet<i64>,
) -> AppResult<()> {
    let mut rename_rows = connection
        .prepare_cached(
            "SELECT id FROM instrument_identity_history
             WHERE exchange = ?1 AND old_symbol = ?2 AND new_symbol = ?3 AND effective_date = ?4
               AND change_type IN ('SYMBOL_CHANGE', 'BOTH')",
        )
        .map_err(text)?;
    let mut name_rows = connection
        .prepare_cached(
            "SELECT id FROM instrument_identity_history
             WHERE exchange = ?1 AND new_symbol = ?2 AND change_type = 'NAME_CHANGE'
               AND effective_date > ?3 AND effective_date <= ?4",
        )
        .map_err(text)?;
    for rename in &chain.renames {
        for id in rename_rows
            .query_map(
                params![exchange, rename.old, rename.new, rename.date],
                |row| row.get(0),
            )
            .map_err(text)?
        {
            ids.insert(id.map_err(text)?);
        }
    }

    // Each symbol with the date it was taken and the date it was left.
    let mut held: Vec<(&str, Option<&str>, Option<&str>)> = Vec::new();
    match chain.renames.first() {
        Some(first) => held.push((&first.old, None, Some(&first.date))),
        None => held.push((&chain.end_symbol, Some(&chain.end_date), None)),
    }
    for (index, rename) in chain.renames.iter().enumerate() {
        let left = chain.renames.get(index + 1).map(|next| next.date.as_str());
        held.push((&rename.new, Some(&rename.date), left));
    }
    for (symbol, taken, left) in held {
        let known = renames_of_symbol(connection, exchange, symbol)?;
        let anchor = taken.or(left).unwrap_or_default();
        let earlier = known
            .iter()
            .rev()
            .find(|item| item.date.as_str() < anchor)
            .map_or("", |item| item.date.as_str());
        let until = left.unwrap_or_else(|| {
            known
                .iter()
                .find(|item| item.date.as_str() > anchor)
                .map_or(NO_LATER_DATE, |item| item.date.as_str())
        });
        for id in name_rows
            .query_map(params![exchange, symbol, earlier, until], |row| row.get(0))
            .map_err(text)?
        {
            ids.insert(id.map_err(text)?);
        }
    }
    Ok(())
}

/// Read the company of a change before the change itself is stored.
pub(super) fn identify_company(
    connection: &Connection,
    event: &IdentityEvent<'_>,
) -> AppResult<CompanyIdentity> {
    let exchange = event.exchange;
    let saved_rename = rename_of(
        event.action_type,
        event.effective_date,
        event.old_symbol,
        Some(event.new_symbol),
    );
    let mut chain = match &saved_rename {
        Some(rename) => chain_through(connection, exchange, rename.clone())?,
        None => chain_at(connection, exchange, event.new_symbol, event.effective_date)?,
    };
    let mut row_ids = BTreeSet::new();
    rows_of_chain(connection, exchange, &chain, &mut row_ids)?;

    // The history can miss a rename. The ISIN then joins its parts, and the latest
    // part names the present symbol.
    let mut own_seen = event.effective_date.to_string();
    let mut latest_other: Option<((String, bool), Chain)> = None;
    let mut isins = BTreeSet::new();
    let mut open_isins = isins_of_rows(connection, &row_ids)?;
    open_isins.extend(event.isin.map(str::to_string));
    while let Some(isin) = open_isins.pop() {
        if isins.contains(&isin) {
            continue;
        }
        for row in rows_with_isin(connection, exchange, event.new_symbol, &isin)? {
            row_ids.insert(row.id);
            if chain.names(&row.symbol) {
                own_seen = own_seen.max(row.date);
                continue;
            }
            let other = match row.rename {
                Some(rename) => chain_through(connection, exchange, rename)?,
                None => chain_at(connection, exchange, &row.symbol, &row.date)?,
            };
            let mut other_ids = BTreeSet::new();
            rows_of_chain(connection, exchange, &other, &mut other_ids)?;
            open_isins.extend(isins_of_rows(connection, &other_ids)?);
            row_ids.append(&mut other_ids);
            let age = other.age(&row.date);
            if !chain.names(&other.end_symbol)
                && latest_other.as_ref().is_none_or(|(known, _)| age > *known)
            {
                latest_other = Some((age, other));
            }
        }
        isins.insert(isin);
    }
    if let Some((age, other)) = latest_other {
        if age > chain.age(&own_seen) {
            chain = other;
        }
    }
    // No symbol of these renames is in use, but one without any saved rename is.
    let active = active_symbols(connection, exchange, event.new_symbol, &isins)?;
    if !chain.renames.is_empty() && active.len() == 1 {
        for symbol in active {
            if !chain.names(&symbol) && renames_of_symbol(connection, exchange, &symbol)?.is_empty()
            {
                chain = Chain::symbol_only(&symbol, event.effective_date);
            }
        }
    }

    let is_latest_symbol = chain.end_symbol == event.new_symbol
        && (saved_rename.is_none() || chain.renames.last() == saved_rename.as_ref());
    let later_name = later_name(connection, event, &row_ids)?;
    Ok(CompanyIdentity {
        current_symbol: chain.end_symbol,
        current_since: chain.end_date,
        later_name,
        is_latest_symbol,
        row_ids,
    })
}

fn later_name(
    connection: &Connection,
    event: &IdentityEvent<'_>,
    row_ids: &BTreeSet<i64>,
) -> AppResult<Option<String>> {
    let mut statement = connection
        .prepare_cached(
            "SELECT effective_date, COALESCE(new_name, current_name)
             FROM instrument_identity_history
             WHERE id = ? AND change_type IN ('NAME_CHANGE', 'BOTH')",
        )
        .map_err(text)?;
    let mut newest: Option<(String, String)> = None;
    for id in row_ids {
        let mut rows = statement.query([id]).map_err(text)?;
        while let Some(row) = rows.next().map_err(text)? {
            let date: String = row.get(0).map_err(text)?;
            let Some(name) = row.get::<_, Option<String>>(1).map_err(text)? else {
                continue;
            };
            if date.as_str() > event.effective_date
                && newest.as_ref().is_none_or(|(known, _)| date >= *known)
            {
                newest = Some((date, name));
            }
        }
    }
    Ok(newest.map(|(_, name)| name))
}

#[cfg(test)]
mod tests;
