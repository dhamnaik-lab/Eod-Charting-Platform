//! The Symbol Manager, without its window and without a network.
//!
//! - [`SymbolList`] keeps the list of one broker in a file of its own, outside
//!   the user's databases, and searches in it.
//! - [`links`] says how the symbols of a database fit that list, and keeps
//!   what the user decided in the database.
//!
//! A symbol keeps its name in the database, whatever a broker calls it. **Only
//! the very same name fits by itself.** Everything else is a question to the
//! user, never a guess.

pub mod links;
mod list;

pub use list::{Found, ListInfo, Search, SymbolList};

fn failed(error: impl std::fmt::Display) -> String {
    format!("The symbols could not be read: {error}")
}
