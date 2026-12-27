// Tests of the engine as a whole. The simulator and the figures have their own beside them.
//
// Bars, databases and price files are made up by the tests, in the system's folder for
// temporary files.

mod admission;
mod database;
mod intraday;
mod job;
mod parity;
mod run;
mod saved_runs;

use super::admission::{admit_value, AdmittedRequest};
use super::run::{BacktestSource, SymbolFacts};
use crate::database::DividendFact;
use crate::native_scanner::ast::PriceBasisV1;
use crate::native_scanner::reader::NativeBar;
use crate::native_scanner::scan::ScanTarget;
use chrono::{Datelike, NaiveDate};
use serde_json::{json, Value};
use std::collections::BTreeMap;

/// EMA 9 crosses above EMA 21.
fn ema_cross() -> Value {
    json!({ "kind": "signalRule", "rule": {
        "id": "own:entry", "label": "EMA cross", "conditionType": "crosses_above",
        "seriesA": { "kind": "ema", "period": 9, "source": "close" },
        "seriesB": { "kind": "ema", "period": 21, "source": "close" },
    }})
}

/// RSI 14 crosses below 45.
fn rsi_falls() -> Value {
    json!({ "kind": "signalRule", "rule": {
        "id": "own:exit", "label": "RSI falls", "conditionType": "crosses_below",
        "seriesA": { "kind": "rsi", "period": 14, "source": "close" },
        "seriesB": { "kind": "constant", "value": 45 },
    }})
}

fn price(field: &str) -> Value {
    json!({ "kind": "field", "field": field, "lookback": 0 })
}

fn number(value: f64) -> Value {
    json!({ "kind": "number", "value": value })
}

fn indicator(name: &str, period: usize) -> Value {
    json!({ "kind": "indicator", "name": name, "period": period, "input": price("close") })
}

fn compare(op: &str, left: Value, right: Value) -> Value {
    json!({ "kind": "binary", "op": op, "left": left, "right": right })
}

fn expression(expression: Value) -> Value {
    json!({ "kind": "expression", "expression": expression })
}

/// A request with nothing wrong in it, for these symbols of NSE.
fn request(symbols: &[&str]) -> Value {
    let targets: Vec<Value> = symbols
        .iter()
        .map(|symbol| json!({ "exchange": "NSE", "symbol": symbol }))
        .collect();
    json!({
        "version": 1,
        "runId": "run-1",
        "targets": targets,
        "entry": ema_cross(),
        "exit": rsi_falls(),
        "rules": {
            "stopLossPct": 3.0, "targetPct": 6.0, "maxHoldingBars": 20,
            "costPctPerSide": 0.1, "tradeAmount": 100_000.0,
        },
    })
}

/// The two strategies of the tests: one of signal rules, one of formulas.
fn strategies(symbols: &[&str]) -> [Value; 2] {
    let mut formulas = request(symbols);
    formulas["entry"] = expression(compare(
        "and",
        compare("gt", price("close"), indicator("sma", 20)),
        compare("gt", indicator("rsi", 14), number(55.0)),
    ));
    formulas["exit"] = expression(compare("lt", price("close"), indicator("sma", 20)));
    [request(symbols), formulas]
}

fn admitted(request: Value) -> AdmittedRequest {
    admit_value(request).expect("a request that can be run")
}

fn target(symbol: &str) -> ScanTarget {
    ScanTarget {
        exchange: "NSE".to_string(),
        symbol: symbol.to_string(),
    }
}

/// Working days from 1 January 2020 on.
fn dates(count: usize) -> Vec<u32> {
    NaiveDate::from_ymd_opt(2020, 1, 1)
        .unwrap()
        .iter_days()
        .filter(|day| day.weekday().num_days_from_monday() < 5)
        .take(count)
        .map(|day| day.year() as u32 * 10_000 + day.month() * 100 + day.day())
        .collect()
}

fn bar(date: u32, open: f64, high: f64, low: f64, close: f64) -> NativeBar {
    NativeBar {
        date,
        open,
        high,
        low,
        close,
        prev_close: None,
        volume: 1_000.0,
        open_interest: 0.0,
    }
}

/// A made-up walk with gaps, in steps of 0.05. One bar in 30 is locked.
fn walk(count: usize, mut seed: u64) -> Vec<NativeBar> {
    let mut random = move |below: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % below) as i64
    };
    let price = |steps: i64| steps as f64 / 20.0;
    let mut close = 10_000_i64;
    dates(count)
        .into_iter()
        .map(|date| {
            let open = close + random(61) - 30;
            if random(30) == 0 {
                close = open;
                return bar(date, price(open), price(open), price(open), price(open));
            }
            close = (open + random(241) - 119).max(2_000);
            let (high, low) = (
                open.max(close) + 1 + random(60),
                open.min(close) - 1 - random(60),
            );
            bar(date, price(open), price(high), price(low), price(close))
        })
        .collect()
}

/// Bars that never were in a database. The raw price is twice the adjusted one.
#[derive(Default, Clone)]
struct MadeUp {
    bars: BTreeMap<String, Vec<NativeBar>>,
    built: Vec<String>,
    dividends: BTreeMap<String, Vec<u32>>,
    dividend_facts: BTreeMap<String, Vec<DividendFact>>,
    calculated: Vec<String>,
    unreadable: Vec<String>,
    broken: Vec<String>,
    without_raw: bool,
    /// Optional newest exchange trade date (YYYYMMDD) before `to_date` capping.
    exchange_last: Option<u32>,
    /// When true, alters the last bar of any adjusted page requested with an `up_to` bound,
    /// simulating a file change between historical pages.
    tamper_page_overlap: bool,
}

impl MadeUp {
    fn with(symbols: &[(&str, Vec<NativeBar>)]) -> Self {
        Self {
            bars: symbols
                .iter()
                .map(|(symbol, bars)| (symbol.to_string(), bars.clone()))
                .collect(),
            ..Self::default()
        }
    }
}

impl BacktestSource for MadeUp {
    fn database_identity(&self) -> &str {
        "made-up#1"
    }

    fn bars(
        &self,
        target: &ScanTarget,
        basis: PriceBasisV1,
        up_to: Option<u32>,
        most: usize,
    ) -> Result<Vec<NativeBar>, String> {
        assert!(!self.broken.contains(&target.symbol), "a test breaks here");
        if self.unreadable.contains(&target.symbol) {
            return Err("The file is damaged.".to_string());
        }
        if self.without_raw && basis == PriceBasisV1::Raw {
            return Err("The raw file is damaged.".to_string());
        }
        let bars = self.bars.get(&target.symbol).cloned().unwrap_or_default();
        let end = up_to.map_or(bars.len(), |date| {
            bars.partition_point(|bar| bar.date <= date)
        });
        let mut bars = bars[end.saturating_sub(most)..end].to_vec();
        if self.tamper_page_overlap && basis == PriceBasisV1::Adjusted && up_to.is_some() {
            if let Some(last) = bars.last_mut() {
                last.close += 0.25;
            }
        }
        if basis == PriceBasisV1::Raw {
            for bar in &mut bars {
                bar.open *= 2.0;
                bar.high *= 2.0;
                bar.low *= 2.0;
                bar.close *= 2.0;
            }
        }
        Ok(bars)
    }

    fn facts(&self, target: &ScanTarget) -> Result<SymbolFacts, String> {
        let dividends = if let Some(facts) = self.dividend_facts.get(&target.symbol) {
            facts.clone()
        } else {
            self.dividends
                .get(&target.symbol)
                .map(|dates| {
                    dates
                        .iter()
                        .map(|&date| DividendFact {
                            date,
                            cash_amount: None,
                        })
                        .collect()
                })
                .unwrap_or_default()
        };
        Ok(SymbolFacts {
            built_bars: self.built.contains(&target.symbol),
            dividends,
        })
    }

    fn exchange_last_date(
        &self,
        _exchange: &str,
        up_to: Option<u32>,
    ) -> Result<Option<u32>, String> {
        Ok(self.exchange_last.map(|date| match up_to {
            Some(limit) => date.min(limit),
            None => date,
        }))
    }

    fn calculated_symbols(&self) -> Vec<ScanTarget> {
        self.calculated
            .iter()
            .map(|symbol| target(symbol))
            .collect()
    }
}
