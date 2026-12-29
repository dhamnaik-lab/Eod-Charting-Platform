//! The plugin with a simulated DhamTaHub-X. The real one is not used here, and
//! no real key.

mod support;

use std::io::Write;
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use eod_broker_kit::broker::BrokerMessageV1;
use support::{now, price_line, status_line, stay, Hub, Live, Play, Plugin, KEY};

/// 24 December 2026, 09:15 in India.
const OPEN: i64 = 1_798_083_900;
const STOP: &str = r#"{"type":"stop"}"#;

fn says(lines: String) -> Live {
    Box::new(move |visitor: &mut TcpStream| {
        let _ = visitor.write_all(lines.as_bytes());
        stay(visitor);
    })
}

/// A port on which nothing listens.
fn closed_port() -> u16 {
    let door = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    door.local_addr().unwrap().port()
}

#[test]
fn a_login_is_checked_and_kept() {
    let hub = Hub::start(Play::default());
    let mut plugin = Plugin::start();
    plugin.log_in(KEY, hub.port);
    let mut kept = Vec::new();
    loop {
        match plugin.next() {
            BrokerMessageV1::SaveSecret { name, value } => {
                kept.push((name, value.reveal().to_string()));
            }
            BrokerMessageV1::LoginState { logged_in, .. } => {
                assert!(logged_in);
                break;
            }
            other => panic!("{other:?}"),
        }
    }
    let port = hub.port.to_string();
    assert_eq!(
        kept,
        [
            ("key".to_string(), KEY.to_string()),
            ("port".to_string(), port)
        ]
    );
}

#[test]
fn a_wrong_key_is_said_and_not_kept() {
    let hub = Hub::start(Play::default());
    let mut plugin = Plugin::start();
    plugin.log_in("dthx_another", hub.port);
    // The very next message: nothing is kept before it.
    let BrokerMessageV1::LoginState { problem, .. } = plugin.next() else {
        panic!("something else came first");
    };
    let problem = problem.unwrap();
    assert!(problem.contains("does not know this key"), "{problem}");
    assert!(!problem.contains("dthx_another"), "{problem}");
    plugin.log_in(" ", hub.port);
    assert!(plugin.login_problem().unwrap().contains("Paste the key"));
    // Kept by the app, and removed in DhamTaHub-X since then.
    hub.knows_key.store(false, Ordering::SeqCst);
    plugin.say(&format!(
        r#"{{"type":"login","saved":{{"key":"{KEY}","port":"{}"}}}}"#,
        hub.port
    ));
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("does not know this key"), "{problem}");
}

#[test]
fn it_says_when_dhamtahub_x_is_not_open() {
    let port = closed_port();
    let mut plugin = Plugin::start();
    plugin.log_in(KEY, port);
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("does not answer. Open it"), "{problem}");
    // For Connect, the kept key stays good, and the app hears the real reason.
    plugin.say(&format!(
        r#"{{"type":"login","saved":{{"key":"{KEY}","port":"{port}"}}}}"#
    ));
    assert_eq!(plugin.login_problem(), None);
    let problem = plugin.find("NSE:RELIANCE").unwrap_err();
    assert!(problem.contains("does not answer. Open it"), "{problem}");
    plugin.start_prices("NSE:RELIANCE");
    let problem = plugin.disconnected_within(10);
    assert!(problem.contains("does not answer. Open it"), "{problem}");
}

#[test]
fn it_says_when_something_else_is_on_the_port() {
    let door = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = door.local_addr().unwrap().port();
    thread::spawn(move || {
        for mut visitor in door.incoming().flatten() {
            let _ = visitor.write_all(b"HTTP/1.1 404 Not Found\r\n\r\n<html></html>");
            let _ = visitor.shutdown(std::net::Shutdown::Write);
            // To the end of the request. A connection that is closed with a part
            // of it unread is reset, and then the answer can be lost on its way.
            let _ = std::io::copy(&mut visitor, &mut std::io::sink());
        }
    });
    let mut plugin = Plugin::start();
    plugin.log_in(KEY, port);
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("Another program answers"), "{problem}");
}

#[test]
fn it_says_when_the_broker_is_not_connected_there() {
    let hub = Hub::start(Play {
        connected: false,
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&hub);
    let problem = plugin.find("NSE:RELIANCE").unwrap_err();
    assert!(problem.contains("not connected to Definedge"), "{problem}");
    let hub = Hub::start(Play {
        broker: None,
        connected: false,
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&hub);
    let problem = plugin.find("NSE:RELIANCE").unwrap_err();
    assert!(problem.contains("no broker gives it"), "{problem}");
}

#[test]
fn too_many_symbols_are_said_before_the_prices_start() {
    let hub = Hub::start(Play {
        allowed: 2,
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&hub);
    // Two that it has, and one that it does not have.
    let found = plugin.find("NSE:RELIANCE NSE:M&M NSE:NOBODY").unwrap();
    assert_eq!(found.iter().filter(|one| one.known).count(), 2);
    let problem = plugin.find("NSE_INDEX:NIFTY").unwrap_err();
    assert!(
        problem.contains("Definedge allows 2 live symbols"),
        "{problem}"
    );
}

#[test]
fn a_refusal_of_dhamtahub_x_is_passed_on_without_the_key() {
    let hub = Hub::start(Play {
        refuses_live: Some((
            409,
            format!(
                r#"{{"error":"too_many_symbols","message":"20 are free now, and 30 more are asked for. {KEY}"}}"#
            ),
        )),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&hub);
    plugin.start_prices("NSE:RELIANCE");
    let problem = plugin.disconnected_within(10);
    assert_eq!(problem, "20 are free now, and 30 more are asked for. ***");
}

#[test]
fn only_the_very_symbol_is_known() {
    let hub = Hub::start(Play::default());
    let mut plugin = Plugin::logged_in(&hub);
    let asked = "NSE:RELIANCE NSE:M&M NSE_INDEX:NIFTY NSE_INDEX:NIFTYIT BSE:AEGISTEST \
                 BSE:RELIANCE NSE:INFRA NSE:M-M NSE:NIFTY NSE:reliance NSE_INDEX:NIFTY50";
    let found = plugin.find(asked).unwrap();
    let names: Vec<_> = found.iter().map(|one| one.name.as_deref()).collect();
    let mut known = vec![
        Some("RELIANCE"),
        Some("M-M"),
        Some("NIFTY"),
        Some("NIFTY-IT"),
        Some("AEGISTEST"),
    ];
    known.resize(11, None);
    assert_eq!(names, known);
    // The list is loaded once for all of them.
    assert_eq!(hub.count("/v1/symbols"), 2);
}

#[test]
fn prices_come_as_they_were_sent() {
    let lines = [
        status_line(true),
        price_line("RELIANCE", OPEN, "1234.05", 51_200),
        price_line("NIFTY", OPEN + 1, "26001.123456", 0),
        // No price, no time, too small a digit, and nobody asked for it.
        r#"{"type":"price","symbol":"RELIANCE","time":null,"price":1.5,"volume":1}"#.to_string()
            + "\n",
        r#"{"type":"price","symbol":"M-M","time":"2026-12-24T09:15:00+05:30","price":null,"volume":0,"problem":"None yet."}"#.to_string()
            + "\n",
        price_line("M-M", OPEN, "1.123456789", 1),
        price_line("M-M", OPEN, "1.123456789", 1),
        price_line("TCS", OPEN, "1", 1),
        "{\"type\":\"news\",\"symbol\":5}\n".to_string(),
        price_line("M-M", OPEN + 2, "3100.5", 7),
        "{\"type\":\"skipped\",\"count\":12}\n".to_string(),
        "{\"type\":\"alive\"}\n".to_string(),
        "{\"type\":\"removed\",\"symbol\":\"M-M\",\"reason\":\"No room.\"}\n".to_string(),
    ];
    let hub = Hub::start(Play {
        // In pieces that do not end with a line.
        live: Box::new(move |visitor| {
            for piece in lines.concat().as_bytes().chunks(700) {
                let _ = visitor.write_all(piece);
                thread::sleep(Duration::from_millis(20));
            }
            stay(visitor);
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&hub);
    plugin.start_prices("NSE:M&M NSE_INDEX:NIFTY NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let (mut prices, mut others) = (Vec::new(), Vec::new());
    while others.len() < 4 {
        match plugin.next() {
            BrokerMessageV1::Prices { prices: some } => prices.extend(some),
            other => others.push(other),
        }
    }
    // Said once.
    let BrokerMessageV1::Log { message, .. } = others.remove(0) else {
        panic!("{others:?}");
    };
    assert!(message.contains("more than 8 decimals"), "{message}");
    let read: Vec<_> = prices
        .iter()
        .map(|one| (one.symbol, one.time_us, one.price.as_str(), one.volume))
        .collect();
    let second = 1_000_000;
    assert_eq!(
        read,
        [
            (2, OPEN * second, "1234.05", Some(51_200)),
            (1, (OPEN + 1) * second, "26001.123456", None),
            (0, (OPEN + 2) * second, "3100.5", Some(7)),
        ]
    );
    assert_eq!(
        others,
        [
            BrokerMessageV1::Skipped { count: 12 },
            BrokerMessageV1::Alive,
            BrokerMessageV1::Removed {
                symbol: 0,
                reason: "No room.".to_string()
            },
        ]
    );
    // One request for all symbols, by their names there.
    let asked = hub.asked.lock().unwrap();
    let live: Vec<_> = asked.iter().filter(|path| path.contains("/live")).collect();
    assert_eq!(live.len(), 1);
    for name in ["M-M", "NIFTY", "RELIANCE"] {
        assert!(live[0].contains(name), "{}", live[0]);
    }
    drop(asked);
    // Stopping frees the symbols there.
    assert_eq!(hub.open.load(Ordering::SeqCst), 1);
    plugin.say(r#"{"type":"stopPrices"}"#);
    assert!(!plugin.disconnected_within(3).is_empty());
    let until = Instant::now() + Duration::from_secs(3);
    while hub.open.load(Ordering::SeqCst) > 0 {
        assert!(Instant::now() < until, "the connection is still open");
        thread::sleep(Duration::from_millis(20));
    }
    assert!(plugin.ends(Some(STOP)));
}

#[test]
fn a_lost_connection_is_said_and_the_app_connects_again() {
    let hub = Hub::start(Play {
        live: Box::new(|visitor| {
            let lines = status_line(true) + &price_line("RELIANCE", now(), "1234.05", 5);
            let _ = visitor.write_all(lines.as_bytes());
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&hub);
    for times in 1..=2 {
        plugin.start_prices("NSE:RELIANCE");
        assert_eq!(plugin.next(), BrokerMessageV1::Connected);
        assert_eq!(plugin.next_prices().len(), 1);
        assert!(plugin.disconnected_within(3).contains("has ended"));
        // Not by itself.
        assert!(plugin.is_silent_for(Duration::from_secs(2)));
        assert_eq!(hub.count("/v1/live"), times);
    }
}

#[test]
fn a_break_between_dhamtahub_x_and_its_broker_is_a_gap() {
    let lines = status_line(true)
        + &price_line("RELIANCE", OPEN, "1234.05", 5)
        + &status_line(false)
        + &price_line("RELIANCE", OPEN + 9, "1", 6);
    let hub = Hub::start(Play {
        live: says(lines),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&hub);
    plugin.start_prices("NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    assert_eq!(plugin.next_prices()[0].price, "1234.05");
    let problem = plugin.disconnected_within(3);
    assert!(
        problem.contains("lost its connection to Definedge"),
        "{problem}"
    );
    assert!(plugin.is_silent_for(Duration::from_secs(1)));
}

#[test]
fn it_waits_a_moment_for_the_broker() {
    let hub = Hub::start(Play {
        live: Box::new(|visitor| {
            let known = status_line(false) + &price_line("RELIANCE", OPEN, "1234.05", 5);
            let _ = visitor.write_all(known.as_bytes());
            thread::sleep(Duration::from_secs(2));
            let _ = visitor.write_all(status_line(true).as_bytes());
            stay(visitor);
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&hub);
    plugin.start_prices("NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    assert_eq!(plugin.next_prices()[0].price, "1234.05");

    // Not longer than the app waits.
    let hub = Hub::start(Play {
        live: says(status_line(false)),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&hub);
    plugin.start_prices("NSE:RELIANCE");
    let problem = plugin.disconnected_within(10);
    assert!(problem.contains("not connected to Definedge"), "{problem}");
}

#[test]
fn a_key_that_is_removed_while_it_is_connected_ends_the_login() {
    let hub = Hub::start(Play {
        live: Box::new(|visitor| {
            let _ = visitor.write_all(status_line(true).as_bytes());
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&hub);
    plugin.start_prices("NSE:RELIANCE");
    assert!(plugin.disconnected_within(10).contains("has ended"));
    hub.knows_key.store(false, Ordering::SeqCst);
    plugin.start_prices("NSE:RELIANCE");
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("does not know this key"), "{problem}");
}

/// This takes 30 seconds, because the time is a part of the rule.
#[test]
fn thirty_seconds_without_a_line_are_a_broken_connection() {
    let hub = Hub::start(Play {
        live: says(status_line(true) + "{\"type\":\"al"),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&hub);
    plugin.start_prices("NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let begin = Instant::now();
    let problem = plugin.disconnected_within(35);
    assert!(problem.contains("no sign of life"), "{problem}");
    assert!(begin.elapsed() > Duration::from_secs(28));
}

#[test]
fn a_server_that_does_not_answer_is_said_in_time() {
    let hub = Hub::start(Play {
        hangs: true,
        ..Play::default()
    });
    let mut plugin = Plugin::start();
    plugin.log_in(KEY, hub.port);
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("did not answer in time"), "{problem}");
}

#[test]
fn it_ends_while_dhamtahub_x_hangs() {
    let hub = Hub::start(Play {
        hangs: true,
        ..Play::default()
    });
    // The app was killed: its end of the line is gone without a word.
    for last_word in [Some(STOP), None] {
        let mut plugin = Plugin::start();
        plugin.log_in(KEY, hub.port);
        thread::sleep(Duration::from_millis(500));
        assert!(plugin.ends(last_word), "{last_word:?}");
    }
    let hub = Hub::start(Play {
        live: says(status_line(true)),
        ..Play::default()
    });
    for last_word in [Some(STOP), None] {
        let mut plugin = Plugin::logged_in(&hub);
        plugin.start_prices("NSE:RELIANCE");
        assert_eq!(plugin.next(), BrokerMessageV1::Connected);
        assert!(plugin.ends(last_word), "{last_word:?}");
    }
}

#[test]
fn history_is_asked_for_in_indian_time_and_without_the_end() {
    let bar = |minute: i64, prices: &str| {
        let time = support::time::india_text(OPEN + minute * 60);
        format!(r#"["{time}+05:30",{prices},1500,0]"#)
    };
    let bars = [
        bar(-1, "10,11,9,10"),
        bar(0, "10.5,11,10.25,10.75"),
        // Not possible: the high is below the open.
        bar(1, "10.5,10,9,9.5"),
        bar(2, "10.75,10.75,10.75,10.75"),
        bar(3, "10,11,9,10"),
    ];
    let hub = Hub::start(Play {
        history: format!(
            r#"{{"symbol":"M-M","interval":"1m","columns":[],"bars":[{}]}}"#,
            bars.join(",")
        ),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&hub);
    let (from_us, to_us) = (OPEN * 1_000_000, (OPEN + 180) * 1_000_000);
    for size in ["1m", "1d"] {
        plugin.say(&format!(
            r#"{{"type":"history","requestId":4,"symbol":{{"exchange":"NSE","symbol":"M&M"}},"size":"{size}","fromUs":{from_us},"toUs":{to_us}}}"#
        ));
        let BrokerMessageV1::Bars { bars, more, .. } = plugin.next() else {
            panic!("no bars");
        };
        assert!(!more);
        let times: Vec<_> = bars.iter().map(|bar| bar.time_us).collect();
        assert_eq!(times, [from_us, from_us + 120_000_000]);
        assert_eq!(
            (bars[0].low.as_str(), bars[0].volume),
            ("10.25", Some(1_500))
        );
        let path = format!(
            "/v1/history?symbol=M-M&interval={size}&from=2026-12-24T09:15:00&to=2026-12-24T09:17:59"
        );
        assert_eq!(hub.count(&path), 1);
    }
    plugin.say(&format!(
        r#"{{"type":"history","requestId":5,"symbol":{{"exchange":"BSE","symbol":"RELIANCE"}},"size":"1m","fromUs":{from_us},"toUs":{to_us}}}"#
    ));
    let BrokerMessageV1::Failed { message, .. } = plugin.next() else {
        panic!("it gave the bars of NSE");
    };
    assert!(message.contains("does not have BSE:RELIANCE"), "{message}");
}

/// As many as Definedge allows, each with a new price ten times a second.
#[test]
fn many_prices_come_through_whole_and_in_order() {
    static SENT: AtomicUsize = AtomicUsize::new(0);
    let hub = Hub::start(Play {
        live: Box::new(|visitor| {
            let _ = visitor.write_all(status_line(true).as_bytes());
            for round in 0..30 {
                let lines: String = (0..500)
                    .map(|number| {
                        price_line("RELIANCE", OPEN + round, "10.5", round * 500 + number + 1)
                    })
                    .collect();
                let _ = visitor.write_all(lines.as_bytes());
                SENT.fetch_add(500, Ordering::SeqCst);
                thread::sleep(Duration::from_millis(100));
            }
            stay(visitor);
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&hub);
    plugin.start_prices("NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let mut volumes = Vec::new();
    while volumes.len() < 15_000 {
        volumes.extend(plugin.next_prices().iter().filter_map(|one| one.volume));
    }
    assert_eq!(SENT.load(Ordering::SeqCst), 15_000);
    assert!(volumes.iter().copied().eq(1..=15_000));
}
