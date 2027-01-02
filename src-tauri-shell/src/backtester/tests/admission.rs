// What a request may use. "Done when" 4 of the plan: each refused thing with its reason, and
// a request without them accepted.

use super::*;
use crate::backtester::admission::{MAX_CHART_PATTERN_TARGETS, MAX_TARGETS, RSI_NOTE};
use crate::backtester::contract::RefusalV1;

fn refusals(request: Value) -> Vec<RefusalV1> {
    admit_value(request).expect_err("a request that must be refused")
}

/// The field and the code of the only reason, and that its words say something.
fn only_reason(request: Value) -> (String, String) {
    let mut refusals = refusals(request);
    assert_eq!(refusals.len(), 1, "{refusals:?}");
    let refusal = refusals.remove(0);
    assert!(refusal.message.len() > 15, "{refusal:?}");
    (refusal.field, refusal.code)
}

/// The good request with one field changed.
fn with(change: impl FnOnce(&mut Value)) -> Value {
    let mut request = request(&["INFY"]);
    change(&mut request);
    request
}

fn assert_reason(request: Value, field: &str, code: &str) {
    assert_eq!(only_reason(request), (field.to_string(), code.to_string()));
}

#[test]
fn a_request_without_any_of_these_is_accepted() {
    for request in strategies(&["INFY", "M&M", "NIFTY 50"]) {
        let admitted = admitted(request);
        assert_eq!(admitted.run_id, "run-1");
        assert_eq!(admitted.targets[1], target("M&M"));
        assert_eq!(admitted.rules.stop_loss_pct, Some(3.0));
    }
    // Everything that can be left out, left out. A cost of nothing is allowed.
    let smallest = json!({
        "version": 1, "runId": "r", "targets": [{ "exchange": "BSE", "symbol": "ABC#" }],
        "entry": ema_cross(), "rules": { "costPctPerSide": 0, "tradeAmount": 1 },
    });
    let admitted = admitted(smallest);
    assert_eq!((admitted.exit, admitted.from_date), (None, None));
    assert_eq!(admitted.rules.max_holding_bars, None);
}

#[test]
fn version_and_symbols() {
    assert_reason(
        with(|request| request["version"] = json!(2)),
        "version",
        "unsupported-version",
    );
    assert_reason(
        with(|request| request["targets"] = json!([])),
        "targets",
        "missing-targets",
    );
    let many = |count| -> Value {
        (0..count)
            .map(|index| json!({ "exchange": "NSE", "symbol": format!("S{index}") }))
            .collect()
    };
    admitted(with(|request| request["targets"] = many(MAX_TARGETS)));
    assert_reason(
        with(|request| request["targets"] = many(MAX_TARGETS + 1)),
        "targets",
        "missing-targets",
    );
    // Universe runs are admitted without targets; both or neither are refused on `targets`.
    let mut universe_req = request(&[]);
    universe_req["universe"] = json!({ "exchange": "nse", "seriesIn": ["eq", "be"] });
    let admitted_u = admitted(universe_req);
    assert!(admitted_u.targets.is_empty());
    let u = admitted_u.universe.unwrap();
    assert_eq!(u.exchange, "NSE");
    assert_eq!(u.series_in, ["EQ", "BE"]);

    // Missing `targets` field defaults to empty when `universe` is given.
    let no_targets_field = json!({
        "version": 1, "runId": "r-u",
        "universe": { "exchange": "BSE" },
        "entry": ema_cross(),
        "rules": { "costPctPerSide": 0.1, "tradeAmount": 100_000 },
    });
    let admitted_bse = admitted(no_targets_field);
    assert_eq!(admitted_bse.universe.unwrap().exchange, "BSE");

    assert_reason(
        with(|request| request["universe"] = json!({ "exchange": "NSE" })),
        "targets",
        "conflicting-targets",
    );
    assert_reason(
        with(|request| {
            request["targets"] = json!([]);
            request["universe"] = json!({ "exchange": "ALL" });
        }),
        "universe.exchange",
        "invalid-exchange",
    );
    assert_reason(
        with(|request| {
            request["targets"] = json!([]);
            request["universe"] = json!({ "exchange": "NSE", "seriesIn": ["EQ", "BAD SERIES!"] });
        }),
        "universe.seriesIn[1]",
        "invalid-series",
    );
    assert_reason(
        with(|request| request["filters"] = json!({ "minAverageTurnover": 0 })),
        "filters.minAverageTurnover",
        "out-of-range",
    );
    assert_reason(
        with(|request| request["filters"] = json!({ "minAverageTurnover": -500 })),
        "filters.minAverageTurnover",
        "out-of-range",
    );
    let with_filter = admitted(with(|request| {
        request["filters"] = json!({ "minAverageTurnover": 1_000_000.0 });
    }));
    assert_eq!(with_filter.min_average_turnover, Some(1_000_000.0));
    assert_reason(
        with(|request| {
            request["targets"] = json!([
                { "exchange": "NSE", "symbol": "INFY" }, { "exchange": "nse", "symbol": "infy" },
            ])
        }),
        "targets[1]",
        "duplicate-target",
    );
    let (field, _) = only_reason(with(|request| {
        request["targets"][0]["symbol"] = json!("../secret")
    }));
    assert_eq!(field, "targets[0].symbol");
    let (field, _) = only_reason(with(|request| request["runId"] = json!("a b")));
    assert_eq!(field, "runId");
}

#[test]
fn a_signal_rule_the_engine_does_not_calculate() {
    let with_side = |side: Value| with(|request| request["entry"]["rule"]["seriesA"] = side);
    for side in [
        json!({ "kind": "macd", "period": 9, "source": "close" }),
        json!({ "kind": "ema", "period": 201, "source": "close" }),
        json!({ "kind": "rsi", "period": 0, "source": "close" }),
        json!({ "kind": "sma", "period": 20, "source": "volume" }),
    ] {
        assert_reason(with_side(side), "entry.rule", "unsupported-signal-rule");
    }
    assert_reason(
        with(|request| request["exit"]["rule"]["id"] = json!("not-own")),
        "exit.rule",
        "unsupported-signal-rule",
    );
}

#[test]
fn an_expression_the_engine_does_not_take() {
    let with_entry = |value: Value| with(|request| request["entry"] = expression(value));
    // The Scanner's validator refuses unknown node kinds and out-of-range periods.
    assert_reason(
        with_entry(compare(
            "gt",
            price("close"),
            json!({ "kind": "ichimoku", "period": 20 }),
        )),
        "entry.expression.right.kind",
        "unsupported-node",
    );
    // Negative lookback in `ref` is refused.
    assert_reason(
        with_entry(compare(
            "gt",
            price("close"),
            json!({ "kind": "ref", "input": indicator("sma", 5), "lookback": -1 }),
        )),
        "entry.expression.right.lookback",
        "out-of-range",
    );
    // Backtester chartIndicator wilderAtr is admitted, while Scanner's plain `atr` stays refused.
    admitted(with_entry(compare(
        "gt",
        json!({ "kind": "chartIndicator", "name": "wilderAtr", "period": 14 }),
        number(1.0),
    )));
    assert_reason(
        with_entry(compare("gt", price("close"), indicator("sma", 401))),
        "entry.expression.right.period",
        "out-of-range",
    );
    // A part that is missing.
    assert_reason(
        with_entry(json!({ "kind": "binary", "op": "gt", "left": price("close") })),
        "entry.expression",
        "incomplete-request",
    );
    // An average of nothing.
    assert_reason(
        with_entry(compare(
            "gt",
            price("close"),
            json!({ "kind": "indicator", "name": "sma", "period": 20 }),
        )),
        "entry.expression",
        "cannot-be-calculated",
    );
    // A number where a yes or a no is needed.
    for value in [
        price("close"),
        indicator("rsi", 14),
        compare("sub", price("close"), price("open")),
    ] {
        assert_reason(with_entry(value), "entry.expression", "not-a-condition");
    }
}

#[test]
fn atr_and_disallowed_patterns_are_refused() {
    let atr = json!({ "kind": "indicator", "name": "atr", "period": 14 });
    let average_of_atr = json!({
        "kind": "indicator", "name": "ema", "period": 9,
        "input": compare("div", atr.clone(), price("close")),
    });
    for value in [atr, average_of_atr] {
        assert_reason(
            with(|request| request["exit"] = expression(compare("gt", value, number(2.0)))),
            "exit.expression",
            "atr-not-supported",
        );
    }
    // Bullish patterns are admitted as entry sources in B4.
    for id in [
        "chart_double_bottom",
        "chart_breakaway_gap",
        "chart_symmetrical_triangle",
        "candle_hammer_bullish",
    ] {
        let admitted_req = admitted(with(|request| {
            request["entry"] = json!({ "kind": "pattern", "id": id });
        }));
        assert_eq!(
            admitted_req.entry,
            crate::backtester::flags::SignalSource::Pattern { id: id.to_string() }
        );
    }
    // Bearish/neutral candlesticks, unknown pattern ids, pattern as exit, and pattern inside
    // expression are refused with explicit reasons.
    assert_reason(
        with(|request| {
            request["entry"] = json!({ "kind": "pattern", "id": "candle_shooting_star_bearish" })
        }),
        "entry.id",
        "non-bullish-pattern",
    );
    assert_reason(
        with(|request| request["entry"] = json!({ "kind": "pattern", "id": "candle_doji" })),
        "entry.id",
        "non-bullish-pattern",
    );
    assert_reason(
        with(|request| request["entry"] = json!({ "kind": "pattern", "id": "chart_unknown_xyz" })),
        "entry.id",
        "unknown-pattern",
    );
    assert_reason(
        with(|request| request["exit"] = json!({ "kind": "pattern", "id": "chart_double_bottom" })),
        "exit.id",
        "pattern-not-supported",
    );
    assert_reason(
        with(|request| {
            request["entry"] = expression(compare(
                "and",
                json!({ "kind": "pattern", "id": "chart_double_bottom" }),
                compare("gt", price("close"), number(10.0)),
            ))
        }),
        "entry.expression",
        "pattern-not-supported",
    );
    // Chart pattern symbol cap applies to chart patterns, not candlesticks.
    let over_cap: Value = (0..=MAX_CHART_PATTERN_TARGETS)
        .map(|i| json!({ "exchange": "NSE", "symbol": format!("P{i}") }))
        .collect();
    assert_reason(
        with(|request| {
            request["targets"] = over_cap.clone();
            request["entry"] = json!({ "kind": "pattern", "id": "chart_double_bottom" });
        }),
        "targets",
        "too-many-chart-pattern-symbols",
    );
    admitted(with(|request| {
        request["targets"] = over_cap;
        request["entry"] = json!({ "kind": "pattern", "id": "candle_hammer_bullish" });
    }));
}

#[test]
fn numbers_that_make_no_trade() {
    let with_rule = |name: &str, value: f64| with(|request| request["rules"][name] = json!(value));
    assert_reason(
        with_rule("stopLossPct", 100.0),
        "rules.stopLossPct",
        "out-of-range",
    );
    assert_reason(
        with_rule("costPctPerSide", 100.0),
        "rules.costPctPerSide",
        "out-of-range",
    );
    admitted(with_rule("targetPct", 250.0));
    for value in [0.0, -1.0] {
        assert_reason(
            with_rule("stopLossPct", value),
            "rules.stopLossPct",
            "out-of-range",
        );
        assert_reason(
            with_rule("targetPct", value),
            "rules.targetPct",
            "out-of-range",
        );
        assert_reason(
            with_rule("tradeAmount", value),
            "rules.tradeAmount",
            "out-of-range",
        );
    }
    assert_reason(
        with_rule("costPctPerSide", -0.01),
        "rules.costPctPerSide",
        "out-of-range",
    );
    assert_reason(
        with(|request| request["rules"]["maxHoldingBars"] = json!(0)),
        "rules.maxHoldingBars",
        "out-of-range",
    );
}

#[test]
fn dates() {
    let with_dates = |from: u32, to: u32| {
        with(|request| {
            request["fromDate"] = json!(from);
            request["toDate"] = json!(to);
        })
    };
    let admitted = admitted(with_dates(20_240_101, 20_240_101));
    assert_eq!(admitted.from_date, Some(20_240_101));
    assert_reason(
        with_dates(20_240_102, 20_240_101),
        "fromDate",
        "start-after-end",
    );
    assert_reason(with_dates(20_240_101, 20_240_230), "toDate", "not-a-date");
}

#[test]
fn every_reason_is_given_and_not_only_the_first() {
    let refusals = refusals(with(|request| {
        request["version"] = json!(3);
        request["targets"] = json!([]);
        request["entry"] = json!({ "kind": "pattern", "id": "candle_doji" });
        request["exit"] = expression(price("close"));
        request["rules"]["tradeAmount"] = json!(0);
        request["fromDate"] = json!(20_250_101);
        request["toDate"] = json!(20_240_101);
    }));
    let codes: Vec<&str> = refusals
        .iter()
        .map(|refusal| refusal.code.as_str())
        .collect();
    assert_eq!(
        codes,
        [
            "unsupported-version",
            "missing-targets",
            "non-bullish-pattern",
            "not-a-condition",
            "out-of-range",
            "start-after-end",
        ]
    );
}

#[test]
fn a_request_that_cannot_be_read() {
    assert_reason(
        with(|request| request["leverage"] = json!(5)),
        "request",
        "unreadable-request",
    );
    assert_reason(
        with(|request| request["entry"] = json!({ "kind": "script", "text": "buy()" })),
        "request",
        "unreadable-request",
    );
    let refusals = refusals(json!({ "version": 9 }));
    assert_eq!(refusals[0].code, "unsupported-version");
}

/// The chart rounds RSI and a formula does not, so the result says so.
#[test]
fn a_formula_with_rsi_carries_a_note() {
    let [rules, formulas] = strategies(&["INFY"]);
    assert!(admitted(rules).notes.is_empty());
    assert_eq!(admitted(formulas).notes, [RSI_NOTE]);
}

#[test]
fn v3_dynamic_stop_rules_validate_all_fields_and_default_atr_period() {
    let bad = refusals(with(|request| {
        request["rules"]["trailingStopPct"] = json!(100.0);
        request["rules"]["atrPeriod"] = json!(0);
        request["rules"]["atrStopMult"] = json!(-1.0);
        request["rules"]["atrTargetMult"] = json!(0.0);
        request["rules"]["atrTrailingMult"] = json!(-0.5);
        request["rules"]["breakevenTriggerPct"] = json!(0.0);
        request["rules"]["breakevenOffsetPct"] = json!(100.0);
    }));
    let fields: Vec<&str> = bad.iter().map(|r| r.field.as_str()).collect();
    assert_eq!(
        fields,
        [
            "rules.trailingStopPct",
            "rules.atrPeriod",
            "rules.atrStopMult",
            "rules.atrTargetMult",
            "rules.atrTrailingMult",
            "rules.breakevenTriggerPct",
            "rules.breakevenOffsetPct",
        ]
    );

    assert_reason(
        with(|request| {
            request["rules"]["breakevenTriggerPct"] = json!(2.0);
            request["rules"]["breakevenOffsetPct"] = json!(2.0);
        }),
        "rules.breakevenOffsetPct",
        "out-of-range",
    );

    let ok = admitted(with(|request| {
        request["rules"]["atrStopMult"] = json!(2.0);
    }));
    assert_eq!(ok.rules.atr_period, Some(14));
}

#[test]
fn v4_cost_model_serde_camel_case_and_validation() {
    use crate::backtester::contract::CostModelV1;

    let camel = r#"{
        "kind": "itemized",
        "brokeragePct": 0.03,
        "brokerageFlatPerOrder": 0.0,
        "brokerageCapPerOrder": 20.0,
        "sttBuyPct": 0.0,
        "sttSellPct": 0.025,
        "exchangeTxnPct": 0.00297,
        "sebiPct": 0.0001,
        "stampBuyPct": 0.003,
        "gstPct": 18.0,
        "dpChargePerSell": 0.0,
        "slippagePctPerSide": 0.05
    }"#;
    assert!(serde_json::from_str::<CostModelV1>(camel).is_ok());

    let snake = r#"{
        "kind": "itemized",
        "brokerage_pct": 0.03,
        "brokerage_flat_per_order": 0.0,
        "stt_buy_pct": 0.0,
        "stt_sell_pct": 0.025,
        "exchange_txn_pct": 0.00297,
        "sebi_pct": 0.0001,
        "stamp_buy_pct": 0.003,
        "gst_pct": 18.0,
        "dp_charge_per_sell": 0.0,
        "slippage_pct_per_side": 0.05
    }"#;
    assert!(serde_json::from_str::<CostModelV1>(snake).is_err());

    let bad = refusals(with(|request| {
        request["rules"]["slippagePctPerSide"] = json!(50.0);
        request["rules"]["costModel"] = json!({
            "kind": "itemized",
            "brokeragePct": -0.1,
            "brokerageFlatPerOrder": -1.0,
            "brokerageCapPerOrder": -5.0,
            "sttBuyPct": 100.0,
            "sttSellPct": 0.0,
            "exchangeTxnPct": 0.0,
            "sebiPct": 0.0,
            "stampBuyPct": 0.0,
            "gstPct": 18.0,
            "dpChargePerSell": -2.0,
            "slippagePctPerSide": 60.0
        });
    }));
    let fields: Vec<&str> = bad.iter().map(|r| r.field.as_str()).collect();
    for expected in [
        "rules.slippagePctPerSide",
        "rules.costModel.brokeragePct",
        "rules.costModel.brokerageFlatPerOrder",
        "rules.costModel.brokerageCapPerOrder",
        "rules.costModel.sttBuyPct",
        "rules.costModel.dpChargePerSell",
        "rules.costModel.slippagePctPerSide",
    ] {
        assert!(
            fields.contains(&expected),
            "missing {expected} in {fields:?}"
        );
    }
}

#[test]
fn v5_admission_refuses_invalid_price_bounds_and_regime_expression() {
    use crate::backtester::contract::EntryFiltersV1;

    let camel = r#"{
        "minAverageTurnover": 1000000,
        "minClosePrice": 50.0,
        "maxClosePrice": 5000.0,
        "regime": {
            "benchmark": { "exchange": "NSE", "symbol": "NIFTY" },
            "expression": {
                "kind": "binary",
                "op": "gt",
                "left": { "kind": "field", "field": "close", "lookback": 0 },
                "right": { "kind": "number", "value": 100.0 }
            }
        }
    }"#;
    let parsed: EntryFiltersV1 = serde_json::from_str(camel).expect("camelCase filters");
    assert_eq!(parsed.min_close_price, Some(50.0));
    assert_eq!(parsed.max_close_price, Some(5000.0));
    assert!(parsed.regime.is_some());

    let snake = r#"{ "min_close_price": 50.0 }"#;
    assert!(serde_json::from_str::<EntryFiltersV1>(snake).is_err());

    let ok = admitted(with(|request| {
        request["filters"] = json!({
            "minClosePrice": 10.0,
            "maxClosePrice": 500.0,
            "regime": {
                "benchmark": { "exchange": "NSE", "symbol": "NIFTY" },
                "expression": compare("gt", price("close"), indicator("sma", 20))
            }
        });
    }));
    assert_eq!(ok.min_close_price, Some(10.0));
    assert_eq!(ok.max_close_price, Some(500.0));
    assert_eq!(ok.regime.as_ref().unwrap().benchmark.symbol, "NIFTY");

    let bad_bounds = refusals(with(|request| {
        request["filters"] = json!({
            "minClosePrice": 100.0,
            "maxClosePrice": 50.0,
            "regime": {
                "benchmark": { "exchange": "", "symbol": "NIFTY" },
                "expression": price("close")
            }
        });
    }));
    let fields: Vec<&str> = bad_bounds.iter().map(|r| r.field.as_str()).collect();
    assert!(fields.contains(&"filters.maxClosePrice"), "{fields:?}");
    assert!(
        fields
            .iter()
            .any(|f| f.starts_with("filters.regime.benchmark")),
        "{fields:?}"
    );
    assert!(fields.contains(&"filters.regime.expression"), "{fields:?}");

    assert_reason(
        with(|request| request["filters"] = json!({ "minClosePrice": 0.0 })),
        "filters.minClosePrice",
        "out-of-range",
    );
    assert_reason(
        with(|request| request["filters"] = json!({ "maxClosePrice": -10.0 })),
        "filters.maxClosePrice",
        "out-of-range",
    );
    assert_reason(
        with(|request| {
            request["filters"] = json!({
                "regime": {
                    "benchmark": { "exchange": "NSE", "symbol": "NIFTY" },
                    "expression": json!({ "kind": "pattern", "id": "chart_double_bottom" })
                }
            });
        }),
        "filters.regime.expression",
        "pattern-not-supported",
    );
}

#[test]
fn v6_short_side_admission_and_scanner_refusal() {
    use crate::native_scanner::ast::parse_native_scan_request_v1;

    // Decision F6: daily NSE/BSE short refused without allowDailyCashShort: true.
    assert_reason(
        with(|request| request["rules"]["side"] = json!("short")),
        "rules.allowDailyCashShort",
        "daily-cash-short-not-allowed",
    );

    // A market whose plugin gives no such rule has none.
    admitted(with(|request| {
        request["rules"]["side"] = json!("short");
        request["targets"] = json!([{ "exchange": "NASDAQ", "symbol": "AAPL" }]);
    }));

    // Admitted when explicitly acknowledged.
    let daily_short = admitted(with(|request| {
        request["rules"]["side"] = json!("short");
        request["rules"]["allowDailyCashShort"] = json!(true);
    }));
    assert_eq!(
        daily_short.rules.side,
        crate::backtester::simulator::TradeSide::Short
    );
    assert!(daily_short
        .notes
        .iter()
        .any(|n| n.contains("long-only ownership")));

    // Intraday short admitted without daily cash short flag.
    let intraday_short = admitted(with(|request| {
        request["rules"]["side"] = json!("short");
        request["timeFrame"] = json!("5m");
        request["squareOffMinute"] = json!(915);
    }));
    assert_eq!(
        intraday_short.rules.side,
        crate::backtester::simulator::TradeSide::Short
    );

    // Both mode requires shortEntry.
    assert_reason(
        with(|request| {
            request["rules"]["side"] = json!("both");
            request["rules"]["allowDailyCashShort"] = json!(true);
        }),
        "shortEntry",
        "missing-short-entry",
    );

    // Bearish candlestick pattern admitted as shortEntry.
    let bearish_short = admitted(with(|request| {
        request["rules"]["side"] = json!("both");
        request["rules"]["allowDailyCashShort"] = json!(true);
        request["shortEntry"] = json!({ "kind": "pattern", "id": "candle_shooting_star_bearish" });
    }));
    assert!(bearish_short.short_entry.is_some());

    // Scanner MUST reject all 4 new V6 indicators.
    for expr in [
        json!({ "kind": "chartIndicator", "name": "vwap" }),
        json!({ "kind": "chartIndicator", "name": "donchianupper", "period": 20 }),
        json!({ "kind": "chartIndicator", "name": "roc", "period": 12, "input": price("close") }),
        json!({ "kind": "chartIndicator", "name": "obv" }),
    ] {
        let env = json!({
            "schemaVersion": 1,
            "requestedRunId": "scanner-v6-reject",
            "universe": { "source": "explicitTargets", "targets": [{ "exchange": "NSE", "symbol": "INFY" }] },
            "evaluation": { "evaluateHistory": false, "priceBasis": "raw" },
            "rules": [{ "id": "r1", "expression": compare("gt", expr, number(0.0)) }],
        });
        assert!(parse_native_scan_request_v1(&env).is_err());
    }
}

#[test]
fn ict_smt_div_admission_requires_secondary_symbol_and_refuses_in_regime() {
    let smt_expr = json!({
        "kind": "binary",
        "op": "eq",
        "left": { "kind": "chartIndicator", "name": "ict_smt_div", "leftLen": 5, "rightLen": 2 },
        "right": { "kind": "number", "value": 1.0 }
    });

    // Missing secondarySymbol refused cleanly.
    assert_reason(
        with(|request| {
            request["entry"] = expression(smt_expr.clone());
        }),
        "secondarySymbol",
        "missing-secondary-symbol",
    );

    // ict_smt_div inside market regime formula refused cleanly.
    assert_reason(
        with(|request| {
            request["secondarySymbol"] = json!({ "exchange": "NSE", "symbol": "BANKNIFTY" });
            request["filters"] = json!({
                "regime": {
                    "benchmark": { "exchange": "NSE", "symbol": "NIFTY50" },
                    "expression": smt_expr.clone()
                }
            });
        }),
        "filters.regime.expression",
        "smt-not-allowed-in-regime",
    );

    // Valid secondarySymbol accepted for long daily run.
    let ok = admitted(with(|request| {
        request["entry"] = expression(smt_expr.clone());
        request["secondarySymbol"] = json!({ "exchange": "NSE", "symbol": "BANKNIFTY" });
    }));
    assert_eq!(
        ok.secondary_symbol.unwrap(),
        ScanTarget {
            exchange: "NSE".to_string(),
            symbol: "BANKNIFTY".to_string(),
        }
    );

    // F6 daily NSE cash-short refusal still fires when using ict_smt_div on short side.
    let short_refusals = refusals(with(|request| {
        request["entry"] = expression(smt_expr);
        request["secondarySymbol"] = json!({ "exchange": "NSE", "symbol": "BANKNIFTY" });
        request["rules"]["side"] = json!("short");
    }));
    assert!(short_refusals
        .iter()
        .any(|r| r.field == "rules.allowDailyCashShort"));
}
