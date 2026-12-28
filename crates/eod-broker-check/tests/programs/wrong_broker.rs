//! A broker that is right except for one thing, for the tests. The one thing
//! is the content of `mode.txt` beside the program. The PIN is `4711`.

use std::io::{stdin, BufRead};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const SECOND_US: i64 = 1_000_000;

/// The value of the first `"name":…` in a line, without quotes.
fn value<'a>(line: &'a str, name: &str) -> &'a str {
    line.split(&format!("\"{name}\":"))
        .nth(1)
        .and_then(|rest| rest.trim_start_matches('"').split(['"', ',', '}']).next())
        .unwrap_or_default()
}

fn main() {
    let mode = std::env::current_exe()
        .ok()
        .and_then(|program| std::fs::read_to_string(program.with_file_name("mode.txt")).ok())
        .unwrap_or_default();
    let is = |what: &str| mode.trim() == what;
    let mut logged_in = false;
    for line in stdin().lock().lines() {
        let line = line.unwrap_or_default();
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |time| time.as_micros() as i64)
            / SECOND_US
            * SECOND_US;
        match value(&line, "type") {
            "hello" => println!(
                r#"{{"type":"ready","contractVersion":1,"loginFields":[{{"name":"pin","label":"PIN","secret":true}}],"maxSymbols":10,"heartbeatMs":1000,"utcOffsetMinutes":330,"timePrecisionUs":1000000,"volume":"dayTotal","givesSymbolList":{}}}"#,
                mode.contains("list")
            ),
            "login" => {
                logged_in = value(&line, "pin") == "4711" || value(&line, "token") == "kept";
                if is("repeats the pin") {
                    println!(r#"{{"type":"log","level":"info","message":"4711 is a good PIN"}}"#);
                }
                if logged_in && !is("keeps nothing") {
                    println!(r#"{{"type":"saveSecret","name":"token","value":"kept"}}"#);
                }
                println!(r#"{{"type":"loginState","loggedIn":{logged_in}}}"#);
            }
            "findSymbols" => {
                // Every symbol is on a new line then.
                let found: Vec<_> = line
                    .split("{\"exchange\"")
                    .skip(1)
                    .map(|part| {
                        let part = format!("{{\"exchange\"{part}");
                        let (exchange, symbol) = (value(&part, "exchange"), value(&part, "symbol"));
                        let known = match value(&part, "code") {
                            "" => {
                                exchange == "TEST"
                                    && (symbol == "ONE"
                                        || is("guesses") && symbol.starts_with("ONE"))
                            }
                            code => code == "1" && !is("list whose codes do not count"),
                        };
                        format!(
                            r#"{{"exchange":"{exchange}","symbol":"{symbol}","known":{known}}}"#
                        )
                    })
                    .collect();
                println!(
                    r#"{{"type":"symbols","requestId":{},"symbols":[{}]}}"#,
                    value(&line, "requestId"),
                    found.join(",")
                );
            }
            "listSymbols" => {
                let one = |code: &str, symbol: &str| {
                    format!(
                        r#"{{"code":"{code}","name":"One","kind":"share","exchange":"TEST","symbol":"{symbol}"}}"#
                    )
                };
                let list = match mode.trim() {
                    "list without the symbol" => vec![one("1", "TWO")],
                    "list with a code twice" => vec![one("1", "ONE"), one("1", "TWO")],
                    "list with a name twice" => vec![one("1", "ONE"), one("2", "ONE")],
                    _ => vec![one("1", "ONE"), one("2", "TWO")],
                };
                println!(
                    r#"{{"type":"symbolList","requestId":{},"symbols":[{}]}}"#,
                    value(&line, "requestId"),
                    list.join(",")
                );
            }
            "startPrices" if logged_in || is("needs no login") => {
                println!(r#"{{"type":"connected"}}"#);
                let time_us = if is("wrong time zone") {
                    now + 330 * 60 * SECOND_US
                } else {
                    now
                };
                for volume in [5, if is("volume of each trade") { 2 } else { 6 }] {
                    println!(
                        r#"{{"type":"prices","prices":[{{"symbol":0,"timeUs":{time_us},"price":"100.05","volume":{volume}}}]}}"#
                    );
                }
                if is("prints a word") {
                    println!("connected to the broker");
                }
            }
            "startPrices" => println!(r#"{{"type":"failed","message":"Log in first."}}"#),
            "stopPrices" => println!(r#"{{"type":"disconnected","reason":"Stopped."}}"#),
            "history" => {
                let from: i64 = value(&line, "fromUs").parse().unwrap_or_default();
                let start = if is("ignores the period") {
                    from - 60 * SECOND_US
                } else {
                    from
                };
                println!(
                    r#"{{"type":"bars","requestId":{},"bars":[{{"timeUs":{start},"open":"1","high":"2","low":"1","close":"2"}}],"more":false}}"#,
                    value(&line, "requestId")
                );
            }
            "stop" if is("does not stop") => std::thread::sleep(Duration::from_secs(60)),
            "stop" => return,
            _ => {}
        }
    }
}
