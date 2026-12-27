//! The Backtester's engine (Backtester plan, phase B1).
//!
//! Plan: `docs/plans/2026-12-25_IST_BACKTESTER_PLAN.md`.
//!
//! It runs a buy-side strategy over the daily bars of a list of symbols and answers with
//! trades and figures. All of it is calculated here; the front end builds the request and
//! shows the answer. It reads the database and the price files and writes to neither.
//!
//! Two layers, kept apart:
//! - `flags` turns bars into an entry value and an exit value for each bar.
//! - `simulator` turns bars and those values into trades. It knows nothing else.
//!
//! Around them:
//! - `contract`: the request and the answers.
//! - `admission`: a request is accepted, or refused with every reason.
//! - `figures`: trades to figures, with the rule of 30 trades.
//! - `analytics`: curves, monthly rollup, histogram, and MAE/MFE summary.
//! - `export`: streaming CSV and standalone offline HTML tearsheet export.
//! - `run`: one symbol from its bars to its answer.
//! - `job` / `ipc`: a run over the list, its events, its memory and the commands.

pub mod admission;
pub mod analytics;
pub mod baseline;
pub mod contract;
pub mod export;
pub mod figures;
pub mod flags;
pub mod intraday;
pub mod ipc;
pub mod job;
pub mod run;
pub mod saved_runs;
pub mod simulator;

#[cfg(test)]
mod tests;
