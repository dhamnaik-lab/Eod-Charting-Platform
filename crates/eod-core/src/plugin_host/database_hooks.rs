//! Database work that a built-in plugin still does inside this crate.
//!
//! The plugin SDK hands out no SQLite connection. Until the code of a built-in
//! plugin has moved into its own crate, `india_plugins` registers that work here
//! under the plugin's id. The Core then runs it without naming the plugin, and a
//! build without the plugin runs nothing.

use super::BackendPluginRegistry;
use eod_feed_kit::bars::BarBatchFile;
use eod_feed_kit::host::FeedHost;
use eod_plugin_sdk::v1::{PluginError, PluginResult};
use rusqlite::Connection;
use std::path::Path;

/// An exchange calendar that a plugin keeps in the open database.
#[derive(Clone, Copy)]
pub struct SavedCalendarHook {
    /// Whether the open database has the tables of this calendar.
    pub is_present: fn(&Connection) -> bool,
    /// Name of the holiday on an ISO date, or `None` for a trading day and for an
    /// exchange that this calendar does not know.
    pub holiday_name: fn(&Connection, &str, &str) -> Result<Option<String>, String>,
}

/// The rules of a plugin for daily bars on the exchanges that it knows.
#[derive(Clone, Copy)]
pub struct DailyBarHook {
    /// Whether this plugin decides about the bars of an exchange.
    pub owns_exchange: fn(&str) -> bool,
    /// Drop the rows that must not be written. With `false` as the last argument,
    /// a date that is already stored keeps its bar. Runs under the canonical lease.
    pub admit: fn(&Path, &mut Vec<BarBatchFile>, bool) -> Result<(), String>,
    /// Finish the writes that an interruption left in the journal of the database.
    pub recover: fn(&dyn FeedHost, &Path) -> Result<(), String>,
}

/// The ISIN that a symbol had from a date on, as it was just saved.
pub struct IsinEvidence<'a> {
    pub exchange: &'a str,
    pub symbol: &'a str,
    pub isin: &'a str,
    pub effective_date: Option<&'a str>,
}

#[derive(Clone, Copy, Default)]
pub struct DatabaseHooks {
    /// Runs each time a database is opened, after the migrations of all plugins.
    pub after_migrations: Option<fn(&Connection) -> Result<(), String>>,
    /// Runs each time the ISIN history of a symbol is written, on the same connection.
    pub after_isin_evidence: Option<fn(&Connection, &IsinEvidence<'_>) -> Result<(), String>>,
    pub calendar: Option<SavedCalendarHook>,
    pub daily_bars: Option<DailyBarHook>,
}

impl BackendPluginRegistry {
    /// Enroll the database work of an already registered plugin, once.
    #[allow(dead_code)] // Unused in a build without built-in plugins.
    pub fn register_database_hooks(
        &self,
        plugin_id: &'static str,
        hooks: DatabaseHooks,
    ) -> PluginResult<()> {
        let mut state = self.write_state();
        if !state.plugin_index.contains_key(plugin_id) {
            return Err(PluginError::not_found(plugin_id));
        }
        if state.database_hooks.iter().any(|(id, _)| *id == plugin_id) {
            return Err(PluginError::invalid_input(format!(
                "Database hooks of plugin '{plugin_id}' are already registered."
            )));
        }
        state.database_hooks.push((plugin_id, hooks));
        Ok(())
    }

    /// Run the `after_migrations` hooks in registration order. The first error stops the open.
    pub fn run_after_migrations(&self, connection: &Connection) -> Result<(), String> {
        for run in self.hooks(|hooks| hooks.after_migrations) {
            run(connection)?;
        }
        Ok(())
    }

    /// Run the `after_isin_evidence` hooks in registration order. The first error is the caller's.
    pub fn run_after_isin_evidence(
        &self,
        connection: &Connection,
        evidence: &IsinEvidence<'_>,
    ) -> Result<(), String> {
        for run in self.hooks(|hooks| hooks.after_isin_evidence) {
            run(connection, evidence)?;
        }
        Ok(())
    }

    /// Calendars of all plugins that the open database has tables for.
    pub fn saved_calendars(&self, connection: &Connection) -> Vec<SavedCalendarHook> {
        let mut calendars = self.hooks(|hooks| hooks.calendar);
        calendars.retain(|calendar| (calendar.is_present)(connection));
        calendars
    }

    /// Daily-bar rules of all plugins, in registration order.
    pub fn daily_bar_hooks(&self) -> Vec<DailyBarHook> {
        self.hooks(|hooks| hooks.daily_bars)
    }

    // Copies the hooks, so none runs while the registry is locked.
    fn hooks<T>(&self, pick: impl Fn(&DatabaseHooks) -> Option<T>) -> Vec<T> {
        self.read_state()
            .database_hooks
            .iter()
            .filter_map(|(_, hooks)| pick(hooks))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hooks_need_a_registered_plugin_and_an_empty_registry_runs_nothing() {
        let registry = BackendPluginRegistry::new();
        let connection = Connection::open_in_memory().unwrap();
        let error = registry
            .register_database_hooks("no-such-plugin", DatabaseHooks::default())
            .unwrap_err();
        assert_eq!(error.code, "PLUGIN_NOT_FOUND");
        registry.run_after_migrations(&connection).unwrap();
        assert!(registry.saved_calendars(&connection).is_empty());
        assert!(registry.daily_bar_hooks().is_empty());
    }
}
