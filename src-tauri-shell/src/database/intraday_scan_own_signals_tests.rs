// Tests of the user's own signal rules in the intraday scan (part 7c).

use serde_json::{json, Value};

use super::*;
use crate::native_scanner::custom_signals::{evaluate_target, CustomSignalRule};
use crate::native_scanner::scan::ScanTarget;
use crate::scanner_contract::ScannerScalarValueV1::Text;

const CONDITIONS: [&str; 4] = [
    "crosses_above",
    "crosses_below",
    "greater_than",
    "less_than",
];

/// A rule as the app sends it.
pub(crate) fn own(id: &str, condition: &str, first: Value, second: Value) -> OwnRule {
    serde_json::from_value(json!({
        "id": format!("own:{id}"),
        "label": format!("My {id}"),
        "conditionType": condition,
        "seriesA": first,
        "seriesB": second,
    }))
    .unwrap()
}

pub(crate) fn close() -> Value {
    json!({ "kind": "ohlc", "source": "close" })
}

pub(crate) fn level(value: f64) -> Value {
    json!({ "kind": "constant", "value": value })
}

/// An `ema`, `sma` or `rsi` of the close.
pub(crate) fn average(kind: &str, period: usize) -> Value {
    json!({ "kind": kind, "period": period, "source": "close" })
}

/// A made-up walk with prices of two decimals, in steps of 0.05.
fn walk(count: usize, mut seed: u64) -> Vec<NativeBar> {
    let mut random = move |below: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % below) as i64
    };
    let price = |steps: i64| steps as f64 * 5.0 / 100.0;
    let mut steps = 4_000_i64;
    (0..count)
        .map(|index| {
            let open = steps;
            steps += random(21) - 10;
            NativeBar {
                date: 20_000 + index as u32,
                open: price(open),
                high: price(open.max(steps) + random(5)),
                low: price(open.min(steps) - random(5)),
                close: price(steps),
                prev_close: None,
                volume: 1.0,
                open_interest: 0.0,
            }
        })
        .collect()
}

#[test]
fn every_bar_gets_the_answer_the_daily_scan_gives_for_a_last_bar() {
    // Each side the Daily Scan knows, as it is sent here and as it is sent there.
    let price = |source: &str| {
        let side = json!({ "kind": "ohlc", "source": source });
        (side.clone(), side)
    };
    let plot = |kind: &str, period: usize| {
        let plot = format!("{kind}{period}");
        (
            average(kind, period),
            json!({ "kind": "indicator", "plot": plot }),
        )
    };
    let mut sides = ["close", "open", "high", "low", "hl2", "hlc3", "ohlc4"]
        .map(price)
        .to_vec();
    sides.extend([200.0, 60.0].map(|value| (level(value), level(value))));
    sides.extend([
        plot("ema", 20),
        plot("sma", 50),
        plot("sma", 200),
        plot("rsi", 14),
    ]);
    let mut rules = Vec::new();
    let mut daily: Vec<CustomSignalRule> = Vec::new();
    for (first, daily_first) in &sides {
        for (second, daily_second) in &sides {
            for condition in CONDITIONS {
                let rule = own(
                    &rules.len().to_string(),
                    condition,
                    first.clone(),
                    second.clone(),
                );
                rule.check().unwrap();
                daily.push(
                    serde_json::from_value(json!({
                        "id": rule.id,
                        "label": rule.label,
                        "conditionType": condition,
                        "seriesA": daily_first,
                        "seriesB": daily_second,
                    }))
                    .unwrap(),
                );
                rules.push(rule);
            }
        }
    }
    let target = ScanTarget {
        exchange: "X".to_string(),
        symbol: "ABC".to_string(),
    };
    let bars = walk(600, 77);
    let mut found: Vec<(usize, String)> = rules
        .iter()
        .flat_map(|rule| {
            rule.hits(&bars, 0..bars.len(), 100.0)
                .into_iter()
                .map(|hit| (hit.bar, rule.id.clone()))
        })
        .collect();
    let mut expected = Vec::new();
    for last in 1..bars.len() {
        for record in evaluate_target(&target, &bars[..=last], &daily).unwrap() {
            let Some(Text(id)) = record.values.unwrap().remove("rule_id") else {
                panic!("a match without its rule");
            };
            expected.push((last, id));
        }
    }
    found.sort();
    expected.sort();
    assert!(found.len() > 5_000, "only {} matches", found.len());
    assert!(found == expected, "the two scans differ");
}

/// Made by `src/features/scanner/__tests__/ownSignalRules.test.ts`, with the
/// chart's own indicators and signals.
#[test]
fn a_rule_matches_on_the_bars_a_chart_marks() {
    let chart: Value = serde_json::from_str(include_str!(
        "../../../src/features/scanner/fixtures/ownSignalRulesOnAChart.v1.json"
    ))
    .unwrap();
    let price = |value: &Value| value.as_f64().unwrap() / 100.0;
    let bars: Vec<NativeBar> = chart["bars"]
        .as_array()
        .unwrap()
        .iter()
        .map(|bar| NativeBar {
            date: 0,
            open: price(&bar[0]),
            high: price(&bar[1]),
            low: price(&bar[2]),
            close: price(&bar[3]),
            prev_close: None,
            volume: 1.0,
            open_interest: 0.0,
        })
        .collect();
    let cases = chart["cases"].as_array().unwrap();
    assert!(bars.len() >= 500 && cases.len() >= 10);
    for case in cases {
        let rule: OwnRule = serde_json::from_value(case["rule"].clone()).unwrap();
        rule.check().unwrap();
        let hits = rule.hits(&bars, 0..bars.len(), 1.0);
        let found: Vec<_> = hits.iter().map(|hit| json!(hit.bar)).collect();
        assert_eq!(Value::Array(found), case["bars"], "{}", rule.label);
    }
}

#[test]
fn a_rule_needs_as_many_bars_as_its_longer_side() {
    let bars = walk(300, 5);
    for (kind, period, needed) in [
        ("ema", 9, 9),
        ("sma", 30, 30),
        ("rsi", 14, 15),
        ("ema", 1, 1),
    ] {
        let rule = own("a", "crosses_above", average(kind, period), close());
        assert_eq!(rule.bars_before(), needed, "{kind} {period}");
        // The bar before the first judged one has a value, and none before it has.
        let values = rule.series_a.values(&bars);
        assert!(values[needed - 1].is_some());
        assert!(values[..needed - 1].iter().all(Option::is_none));
    }
    let both = own("a", "less_than", average("ema", 9), average("sma", 21));
    assert_eq!((both.bars_before(), both.bars_to_settle()), (21, 90));
    let price = own("a", "less_than", close(), level(5.0));
    assert_eq!((price.bars_before(), price.bars_to_settle()), (1, 1));
    for (kind, bars) in [("ema", 1_000), ("sma", 101), ("rsi", 2_000)] {
        let rule = own("a", "less_than", close(), average(kind, 100));
        assert_eq!(rule.bars_to_settle(), bars, "{kind}");
    }
}

#[test]
fn the_level_is_the_price_of_the_second_side_and_rsi_has_none() {
    let bars = walk(600, 77);
    let hits = |condition: &str, first: Value, second: Value| {
        let rule = own("a", condition, first, second);
        let hits = rule.hits(&bars, 0..bars.len(), 100.0);
        assert!(!hits.is_empty());
        hits
    };
    let over = hits("greater_than", close(), level(bars[0].close));
    assert!(over.iter().all(|hit| {
        (hit.level.unwrap() / 100.0 - bars[0].close).abs() < 1e-9
            && hit.direction == Direction::Bullish
    }));
    for hit in hits("crosses_below", close(), average("sma", 30)) {
        let closes = &bars[hit.bar + 1 - 30..=hit.bar];
        let average = closes.iter().map(|bar| bar.close).sum::<f64>() / 30.0;
        assert!((hit.level.unwrap() / 100.0 - average).abs() < 1e-6);
        assert_eq!(hit.direction, Direction::Bearish);
    }
    let no_level = |hits: Vec<Hit>| hits.iter().all(|hit| hit.level.is_none());
    assert!(no_level(hits("less_than", average("rsi", 14), level(40.0))));
    assert!(no_level(hits(
        "crosses_above",
        average("rsi", 7),
        average("rsi", 21)
    )));
}

#[test]
fn a_rule_that_cannot_be_judged_is_refused_with_its_name() {
    let good = own("a", "crosses_above", average("ema", 200), level(-3.5));
    assert_eq!(good.check(), Ok(()));
    let refused = |change: &dyn Fn(&mut OwnRule)| {
        let mut rule = good.clone();
        change(&mut rule);
        rule.check().unwrap_err()
    };
    for (kind, period, most) in [("ema", 0, 200), ("sma", 201, 200), ("rsi", 101, 100)] {
        let side = serde_json::from_value(average(kind, period)).unwrap();
        let reason = refused(&|rule| rule.series_b = side);
        let name = kind.to_uppercase();
        assert_eq!(
            reason,
            format!("The signal rule \"My a\" uses {name} {period}. A scan calculates {name} 1 to {most}.")
        );
    }
    assert!(refused(&|rule| rule.series_a = Side::Constant { value: f64::NAN }).contains("number"));
    for id in ["a", "own:", "own: ", "signal_golden_cross"] {
        assert!(refused(&|rule| rule.id = id.to_string()).contains("an id"));
    }
    assert!(refused(&|rule| rule.id = format!("own:{}", "a".repeat(129))).contains("an id"));
    for label in [String::new(), " ".to_string(), "a".repeat(257)] {
        assert!(refused(&|rule| rule.label = label.clone()).contains("name"));
    }
    // Nothing the scan does not know is read past.
    for wrong in [
        json!({ "kind": "wema", "period": 9, "source": "close" }),
        json!({ "kind": "ema", "period": 9, "source": "volume" }),
        json!({ "kind": "ema", "period": 9.5, "source": "close" }),
        json!({ "kind": "ema", "period": 9, "source": "close", "offset": 2 }),
        json!({ "kind": "ema", "source": "close" }),
    ] {
        assert!(
            serde_json::from_value::<Side>(wrong.clone()).is_err(),
            "{wrong}"
        );
    }
}
