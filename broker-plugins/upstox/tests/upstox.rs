//! The plugin with a simulated Upstox. The real one is not used here.

mod support;

use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use eod_broker_kit::broker::{BrokerMessageV1, BrokerVolumeUnitV1};
use support::{candles, lists, now, now_ms, say, share, stay, values, wrong};
use support::{Live, Play, Plugin, Upstox, FIRST, LIVE, NIFTY, RELIANCE, RELIANCE_BSE, TOKEN};
use tempfile::TempDir;
use tungstenite::Message;

const STOP: &str = r#"{"type":"stop"}"#;
const DAY: i64 = 86_400;
const INDIA: i64 = 19_800;

fn folder() -> TempDir {
    TempDir::new().unwrap()
}

/// Sends the messages and stays.
fn says(messages: Vec<Vec<u8>>) -> Live {
    Arc::new(move |socket| {
        for message in &messages {
            assert!(say(socket, message.clone()));
        }
        stay(socket);
    })
}

fn note(plugin: &Plugin) -> String {
    match plugin.next() {
        BrokerMessageV1::Log { message, .. } => message,
        other => panic!("{other:?}"),
    }
}

#[test]
fn it_says_what_it_has() {
    let (upstox, folder) = (Upstox::start(Play::default()), folder());
    let mut plugin = Plugin::start(&upstox, &folder);
    plugin.say(r#"{"type":"hello","contractVersion":1}"#);
    let BrokerMessageV1::Ready(ready) = plugin.next() else {
        panic!("no first answer")
    };
    assert!(ready.check().is_ok());
    assert_eq!((ready.max_symbols, ready.history_pause_ms), (2_000, 1_000));
    assert!(ready.login_fields.len() == 1 && ready.login_fields[0].secret);
    // The app cuts a longer text.
    assert!(ready.login_help.chars().count() <= 500);
    let hours = ready.trading_hours.iter();
    let hours: Vec<_> = hours
        .map(|one| (one.exchange.as_str(), one.start_minute, one.end_minute))
        .collect();
    // As the Definedge plugin: 09:15 to 15:45, and shares of BSE to 16:00.
    let expected = [
        ("NSE", 555, 945),
        ("BSE", 555, 960),
        ("NSE_INDEX", 555, 945),
        ("BSE_INDEX", 555, 945),
    ];
    assert_eq!(hours, expected);
    for past in &ready.history {
        assert_eq!((past.minute_days, past.second_days), (30, 0));
        // Since January 2000.
        let first = now() - i64::from(past.daily_days) * DAY;
        assert!((946_665_000..946_665_000 + DAY).contains(&first), "{first}");
        // Only what is proven.
        assert_eq!(past.volume, BrokerVolumeUnitV1::NotKnown);
        assert_eq!(past.daily_adjusted, past.exchange == "NSE");
    }
    assert_eq!(ready.history.len(), 4);
}

#[test]
fn a_login_is_checked_and_kept() {
    let (upstox, folder) = (Upstox::start(Play::default()), folder());
    let mut plugin = Plugin::start(&upstox, &folder);
    plugin.log_in("two words");
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("cannot be right"), "{problem}");
    plugin.log_in(&format!(" {TOKEN} "));
    let BrokerMessageV1::SaveSecret { name, value } = plugin.next() else {
        panic!("not kept");
    };
    assert_eq!((name.as_str(), value.reveal()), ("token", TOKEN));
    assert_eq!(plugin.login_problem(), None);
    // The lists came already, once.
    assert_eq!(upstox.asked("/list/").len(), 2);
    assert!(plugin.find("NSE:RELIANCE").unwrap()[0].known);
    assert_eq!(upstox.asked("/list/").len(), 2);
    // Nothing secret is in a file.
    for file in fs::read_dir(folder.path()).unwrap() {
        let text = fs::read_to_string(file.unwrap().path()).unwrap();
        assert!(!text.contains("made-up"), "{text}");
    }
    // Logged out, it is forgotten.
    plugin.say(r#"{"type":"logout"}"#);
    let BrokerMessageV1::DeleteSecret { name } = plugin.next() else {
        panic!("not forgotten");
    };
    assert_eq!(name, "token");
    let BrokerMessageV1::LoginState { logged_in, .. } = plugin.next() else {
        panic!("no answer");
    };
    assert!(!logged_in);
    plugin.start_prices("NSE:RELIANCE");
    let BrokerMessageV1::Failed { message, .. } = plugin.next() else {
        panic!("not refused");
    };
    assert_eq!(message, "Log in first.");
}

#[test]
fn a_login_that_does_not_work_says_why() {
    let (upstox, folder) = (Upstox::start(Play::default()), folder());
    let mut plugin = Plugin::start(&upstox, &folder);
    plugin.log_in(" ");
    assert_eq!(
        plugin.login_problem().unwrap(),
        "Fill in the Analytics Token."
    );
    plugin.say(r#"{"type":"login"}"#);
    assert_eq!(plugin.login_problem().unwrap(), "Log in again.");
    assert!(upstox.asked("/").is_empty());
    plugin.log_in("another");
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("does not accept"), "{problem}");
    // {"sub":"nobody","exp":1700000000}
    let ended = "x.eyJzdWIiOiJub2JvZHkiLCJleHAiOjE3MDAwMDAwMDB9.y";
    plugin.log_in(ended);
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("has ended"), "{problem}");
    // Something between this PC and Upstox refuses. A typed token is not kept
    // then, and a kept one is not called wrong.
    upstox.play().status = 403;
    plugin.log_in(TOKEN);
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("(HTTP 403)"), "{problem}");
    plugin.log_in_again(TOKEN);
    assert_eq!(plugin.login_problem(), None);
}

#[test]
fn a_kept_login_has_its_end() {
    // {"sub":"nobody","exp":4070908800}
    const LONG: &str = "x.eyJzdWIiOiJub2JvZHkiLCJleHAiOjQwNzA5MDg4MDB9.y";
    let upstox = Upstox::start(Play {
        token: LONG,
        ..Play::default()
    });
    let mut plugin = Plugin::start(&upstox, &folder());
    plugin.log_in_again(LONG);
    let BrokerMessageV1::LoginState { ends_at_us, .. } = plugin.next() else {
        panic!("no answer");
    };
    assert_eq!(ends_at_us, Some(4_070_908_800_000_000));
    // It was taken back at Upstox.
    upstox.play().token = "another";
    plugin.log_in_again(LONG);
    assert!(plugin.login_problem().unwrap().contains("does not accept"));
}

#[test]
fn symbols_have_an_exchange_and_are_never_similar_ones() {
    let (upstox, folder) = (Upstox::start(Play::default()), folder());
    let mut plugin = Plugin::logged_in(&upstox, &folder);
    let asked = "NSE:RELIANCE BSE:RELIANCE NSE:M&M NSE_INDEX:NIFTY BSE_INDEX:SENSEX NSE:NIFTY BSE:M&M NSE:RELIANC NSE:TWICE";
    let found = plugin.find(asked).unwrap();
    let names: Vec<_> = found.iter().map(|one| one.name.as_deref()).collect();
    let known = [
        RELIANCE,
        RELIANCE_BSE,
        "NSE_EQ|INE101A01026",
        NIFTY,
        "BSE_INDEX|SENSEX",
    ];
    assert_eq!(names[..5], known.map(Some));
    assert_eq!(names[5..], [None; 4]);
    assert!(found.iter().all(|one| one.known == one.name.is_some()));
}

#[test]
fn the_list_is_given_without_a_login_and_a_code_counts() {
    let time = now_ms() - 5_000;
    let upstox = Upstox::start(Play {
        live: says(vec![
            values(FIRST, &[(NIFTY, 26000.0, 0, time - 60_000)]),
            values(LIVE, &[(NIFTY, 26001.15, 0, time)]),
        ]),
        ..Play::default()
    });
    let folder = folder();
    let mut plugin = Plugin::start(&upstox, &folder);
    plugin.say(r#"{"type":"listSymbols","requestId":3,"kinds":["share","index","call"]}"#);
    let BrokerMessageV1::SymbolList { symbols, more, .. } = plugin.next() else {
        panic!("no list");
    };
    let codes: Vec<_> = symbols.iter().map(|one| one.code.as_str()).collect();
    let all = [
        RELIANCE,
        "NSE_EQ|INE101A01026",
        NIFTY,
        RELIANCE_BSE,
        "BSE_INDEX|SENSEX",
    ];
    assert_eq!((codes.as_slice(), more), (all.as_slice(), false));
    // An index that was imported from AmiBroker as `NSE:NIFTY`, and the same
    // one under its own name.
    let mut plugin = Plugin::logged_in(&upstox, &folder);
    let linked = format!(r#"{{"exchange":"NSE","symbol":"NIFTY","code":"{NIFTY}"}}"#);
    let named = r#"{"exchange":"NSE_INDEX","symbol":"NIFTY"}"#;
    plugin.say(&format!(
        r#"{{"type":"startPrices","symbols":[{linked},{named}]}}"#
    ));
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let prices = plugin.next_prices();
    // It is an index at Upstox, so it has no volume.
    let shown: Vec<_> = prices
        .iter()
        .map(|one| (one.symbol, one.price.as_str(), one.volume))
        .collect();
    assert_eq!(shown, [(0, "26001.15", None), (1, "26001.15", None)]);
    assert_eq!(upstox.asked("live "), [format!("live {NIFTY}")]);
}

#[test]
fn an_older_list_helps_for_some_days() {
    let (upstox, folder) = (Upstox::start(Play::default()), folder());
    let mut plugin = Plugin::logged_in(&upstox, &folder);
    assert!(plugin.find("NSE:RELIANCE").unwrap()[0].known);
    let path = folder.path().join("symbols.json");
    let text = fs::read_to_string(&path).unwrap();
    let begin = text.find(r#""loaded":"#).unwrap() + 9;
    let end = begin + text[begin..].find(',').unwrap();
    let old = |days: i64| {
        let time = now() - days * DAY;
        fs::write(&path, format!("{}{time}{}", &text[..begin], &text[end..])).unwrap();
    };
    upstox.play().lists = None;
    old(5);
    let mut plugin = Plugin::logged_in(&upstox, &folder);
    let problem = plugin.find("NSE:RELIANCE").unwrap_err();
    assert!(problem.contains("not there (HTTP 503)"), "{problem}");
    old(2);
    let mut plugin = Plugin::logged_in(&upstox, &folder);
    let before = upstox.asked("/list/").len();
    assert!(plugin.find("NSE:RELIANCE NSE:M&M BSE:RELIANCE").unwrap()[2].known);
    // Not once for each symbol.
    assert_eq!(upstox.asked("/list/").len(), before + 1);
    plugin.start_prices("NSE:RELIANCE");
    assert!(note(&plugin).contains("of an earlier day"));
    // The new one takes its place.
    let [nse, bse] = lists();
    upstox.play().lists = Some([nse.replace("INE002A01018", "INE002A01019"), bse]);
    let mut plugin = Plugin::logged_in(&upstox, &folder);
    let found = plugin.find("NSE:RELIANCE").unwrap();
    assert_eq!(found[0].name.as_deref(), Some("NSE_EQ|INE002A01019"));
}

#[test]
fn live_prices_come_with_their_own_time_and_volume() {
    let time = now_ms() - 5_000;
    let upstox = Upstox::start(Play {
        live: says(vec![
            // The last known ones, which can be old.
            values(
                FIRST,
                &[
                    (RELIANCE, 1230.0, 100, time - 50_000_000),
                    (RELIANCE_BSE, 1230.0, 5, time - 50_000_000),
                ],
            ),
            // Only an offer is new.
            values(LIVE, &[(RELIANCE, 1230.0, 100, time - 50_000_000)]),
            b"no message".to_vec(),
            values(
                LIVE,
                &[
                    (RELIANCE_BSE, 1231.0, 9, time + 1),
                    (RELIANCE, 1234.05, 150, time),
                    (NIFTY, 26001.15, 0, time + 2),
                ],
            ),
            values(LIVE, &[(RELIANCE, 1234.05, 175, time + 250)]),
        ]),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&upstox, &folder());
    plugin.start_prices("NSE:RELIANCE NSE_INDEX:NIFTY BSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let next = || {
        let prices = plugin.next_prices().into_iter();
        let all = prices.map(|one| {
            (
                one.symbol,
                one.price,
                one.volume,
                one.time_us / 1_000 - time,
            )
        });
        all.collect::<Vec<_>>()
    };
    let first = [
        (0, "1234.05".to_string(), Some(150), 0),
        (1, "26001.15".to_string(), None, 2),
        (2, "1231.00".to_string(), Some(9), 1),
    ];
    assert_eq!(next(), first);
    assert_eq!(next(), [(0, "1234.05".to_string(), Some(175), 250)]);
    let asked = upstox.asked("live ");
    assert_eq!(asked, [format!("live {RELIANCE}#{NIFTY}#{RELIANCE_BSE}")]);
    // The answer to a ping is a sign of life.
    assert_eq!(plugin.next_within(12), BrokerMessageV1::Alive);
    let stop = Instant::now();
    plugin.say(r#"{"type":"stopPrices"}"#);
    let _ = plugin.break_reason(10);
    // Upstox allows two connections, so the old one is closed.
    let until = stop + Duration::from_secs(1);
    while upstox.open.load(Ordering::SeqCst) != 0 {
        assert!(Instant::now() < until, "still open");
        thread::sleep(Duration::from_millis(20));
    }
    assert!(plugin.ends(Some(STOP)));
}

#[test]
fn a_price_with_a_wrong_time_is_left_out_and_said_once() {
    let ahead = now_ms() + 19_800_000;
    let upstox = Upstox::start(Play {
        live: says(vec![
            values(LIVE, &[(RELIANCE, 1234.05, 1, ahead)]),
            values(LIVE, &[(RELIANCE, 1234.1, 2, ahead)]),
            values(LIVE, &[(RELIANCE_BSE, 1234.1, 2, 0)]),
        ]),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&upstox, &folder());
    plugin.start_prices("NSE:RELIANCE BSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    assert!(note(&plugin).contains("ahead of this PC"));
    assert!(note(&plugin).contains("without a time"));
    assert!(plugin.is_silent_for(Duration::from_secs(1)));
}

#[test]
fn a_break_is_said_and_not_repaired_here() {
    let upstox = Upstox::start(Play {
        live: Arc::new(|socket| {
            let _ = socket.send(Message::text(r#"{"message":"limit of made-up-code"}"#));
            let _ = socket.send(Message::text("more"));
            let _ = socket.close(None);
            stay(socket);
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&upstox, &folder());
    plugin.start_prices("NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    // Its words have the secret of the address in them, so they are not shown.
    assert_eq!(note(&plugin), "Upstox sent a text instead of prices.");
    let reason = plugin.break_reason(10);
    assert!(reason.contains("ended the connection"), "{reason}");
    // The network is gone in the middle.
    upstox.play().live = Arc::new(|_| {});
    plugin.start_prices("NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let _ = plugin.break_reason(10);
    assert!(plugin.is_silent_for(Duration::from_secs(1)));
    assert_eq!(upstox.asked("live ").len(), 2);
    // Each time with a new address, because one works only once.
    assert_eq!(upstox.asked("/authorize").len(), 3);
}

#[test]
fn a_connection_that_hangs_is_given_up() {
    let upstox = Upstox::start(Play {
        hangs: true,
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&upstox, &folder());
    plugin.start_prices("NSE:RELIANCE");
    let reason = plugin.break_reason(10);
    assert!(reason.contains("did not answer"), "{reason}");
    // It stands, and then not even a ping is answered.
    {
        let mut play = upstox.play();
        play.hangs = false;
        play.live = Arc::new(|_| thread::sleep(Duration::from_secs(60)));
    }
    plugin.start_prices("NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let reason = plugin.break_reason(35);
    assert!(reason.contains("no sign of life"), "{reason}");
}

/// The real Upstox did not let the first version log in. Its older document has
/// both names in one answer.
#[test]
fn an_address_with_both_of_its_names_is_used() {
    let upstox = Upstox::start(Play {
        address_names: &["authorized_redirect_uri", "authorizedRedirectUri"],
        ..Play::default()
    });
    let mut plugin = Plugin::start(&upstox, &folder());
    plugin.log_in(TOKEN);
    let kept = plugin.next();
    assert!(
        matches!(kept, BrokerMessageV1::SaveSecret { .. }),
        "{kept:?}"
    );
    assert_eq!(plugin.login_problem(), None);
    plugin.start_prices("NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    // Without any address, it is said that the answer is another one.
    upstox.play().address_names = &[];
    plugin.log_in(TOKEN);
    let _ = plugin.break_reason(10);
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("another form"), "{problem}");
}

#[test]
fn a_connection_that_is_refused_says_why() {
    let upstox = Upstox::start(Play {
        refuses: Some(403),
        // The name that Upstox's own library reads.
        address_names: &["authorizedRedirectUri"],
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&upstox, &folder());
    plugin.start_prices("NSE:RELIANCE");
    let reason = plugin.break_reason(10);
    assert!(reason.contains("(HTTP 403)"), "{reason}");
    assert!(reason.contains("two at a time"), "{reason}");
    // An address of somebody else gets no connection.
    for other in [
        "ws://127.0.0.1.other.com/live?code=made-up-code",
        "ws://127.0.0.1@other.com/live",
        "http://127.0.0.1/live",
    ] {
        upstox.play().address = Some(other);
        plugin.start_prices("NSE:RELIANCE");
        let reason = plugin.break_reason(10);
        assert!(reason.contains("not its own"), "{reason}");
    }
}

#[test]
fn a_login_that_ends_while_live_is_said() {
    let (go, wait) = std::sync::mpsc::channel::<()>();
    let wait = std::sync::Mutex::new(wait);
    let upstox = Upstox::start(Play {
        live: Arc::new(move |socket| {
            let _ = wait.lock().unwrap().recv();
            let _ = socket.close(None);
            stay(socket);
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&upstox, &folder());
    plugin.start_prices("NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    // The token is taken back. The app connects again after the break, and
    // then it is known why.
    upstox.play().token = "another";
    go.send(()).unwrap();
    let _ = plugin.break_reason(10);
    plugin.start_prices("NSE:RELIANCE");
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("log in again"), "{problem}");
}

#[test]
fn it_ends_in_time_also_while_it_waits() {
    let upstox = Upstox::start(Play {
        hangs: true,
        ..Play::default()
    });
    let folder = folder();
    let mut plugin = Plugin::logged_in(&upstox, &folder);
    plugin.start_prices("NSE:RELIANCE");
    thread::sleep(Duration::from_millis(1_500));
    assert!(plugin.ends(Some(STOP)));
    // The app is gone while past prices are waited for.
    upstox.play().history = Box::new(|_| (429, String::new()));
    let mut plugin = Plugin::logged_in(&upstox, &folder);
    plugin.say(&question("NSE:RELIANCE", "1m", now() - DAY, now()));
    thread::sleep(Duration::from_millis(1_500));
    assert!(plugin.ends(None));
}

#[test]
fn two_thousand_symbols_are_asked_for_in_groups() {
    let isin = |number: u32| format!("INE{number:09}");
    let shares: Vec<_> = (1_000..3_000)
        .map(|number| share("NSE_EQ", "EQ", &isin(number), &format!("SHARE{number}")))
        .collect();
    let [nse, bse] = lists();
    let upstox = Upstox::start(Play {
        lists: Some([format!("{nse},{}", shares.join(",")), bse]),
        groups: 20,
        live: Arc::new(move |socket| {
            let time = now_ms();
            let codes: Vec<_> = (1_000..3_000)
                .map(|number| format!("NSE_EQ|{}", isin(number)))
                .collect();
            let all = |price: f64, volume, time| {
                let all = codes.iter().enumerate();
                all.map(|(place, code)| (code.as_str(), price + place as f64, volume, time))
                    .collect::<Vec<_>>()
            };
            say(socket, values(FIRST, &all(1.0, 1, time - DAY * 1_000)));
            say(socket, values(LIVE, &all(1.05, 2, time)));
            stay(socket);
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&upstox, &folder());
    let symbols: Vec<_> = (1_000..3_000).map(|n| format!("NSE:SHARE{n}")).collect();
    plugin.start_prices(&symbols.join(" "));
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let prices = plugin.next_prices();
    assert_eq!(prices.len(), 2_000);
    for (place, price) in prices.iter().enumerate() {
        assert_eq!(price.symbol as usize, place);
        assert_eq!(price.price, format!("{}.05", place + 1));
    }
    let groups = upstox.asked("live ");
    assert_eq!(groups.len(), 20);
    assert!(groups.iter().all(|group| group.split('#').count() == 100));
    plugin.start_prices(&(symbols.join(" ") + " NSE:RELIANCE"));
    let _ = plugin.break_reason(10);
    let BrokerMessageV1::Failed { message, .. } = plugin.next() else {
        panic!("not refused");
    };
    assert!(message.contains("allows 2000"), "{message}");
}

fn question(symbol: &str, size: &str, from: i64, to: i64) -> String {
    let (exchange, symbol) = symbol.split_once(':').unwrap();
    format!(
        r#"{{"type":"history","requestId":7,"symbol":{{"exchange":"{exchange}","symbol":"{symbol}"}},"size":"{size}","fromUs":{},"toUs":{}}}"#,
        from * 1_000_000,
        to * 1_000_000
    )
}

/// Asks for past bars of RELIANCE on NSE.
fn history(plugin: &mut Plugin, size: &str, from: i64, to: i64) -> Result<Vec<i64>, String> {
    plugin.say(&question("NSE:RELIANCE", size, from, to));
    match plugin.next_within(55) {
        BrokerMessageV1::Bars { bars, more, .. } => {
            assert!(!more);
            Ok(bars.iter().map(|bar| bar.time_us / 1_000_000).collect())
        }
        BrokerMessageV1::Failed { message, .. } => Err(message),
        other => panic!("{other:?}"),
    }
}

/// 24 December 2026, 09:15 in India.
const OPEN: i64 = 1_798_083_900;
const PATH: &str = "/history/NSE_EQ%7CINE002A01018/";

#[test]
fn history_keeps_to_the_period_and_the_months() {
    let upstox = Upstox::start(Play {
        // The newest first, and with more than was asked for.
        history: Box::new(|_| {
            let times = ["09:17", "09:16", "09:15", "09:14"];
            let times = times.map(|time| format!("2026-12-24T{time}:00+05:30"));
            (200, candles(&times.each_ref().map(String::as_str)))
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&upstox, &folder());
    let bars = history(&mut plugin, "1m", OPEN, OPEN + 120).unwrap();
    assert_eq!(bars, [OPEN, OPEN + 60]);
    let only = format!("{PATH}minutes/1/2026-12-24/2026-12-24");
    assert_eq!(upstox.asked("/history/"), [only]);
    // 60 days, as the app asks for at most, over two borders of months. Each
    // part has less than a month, and nothing is missing between them.
    let before = Instant::now();
    history(&mut plugin, "1m", OPEN - 60 * DAY, OPEN).unwrap();
    let asked = upstox.asked("/history/");
    let parts = ["2026-12-24/2026-11-25", "2026-11-24/2026-10-25"];
    assert_eq!(
        asked[1..],
        parts.map(|part| format!("{PATH}minutes/1/{part}"))
    );
    // One request a second keeps to every limit.
    assert!(before.elapsed() >= Duration::from_millis(1_000));
    // Upstox has nothing before January 2022, so it is not asked.
    let old = OPEN - 6 * 365 * DAY;
    assert_eq!(history(&mut plugin, "1m", old, old + DAY), Ok(Vec::new()));
    assert_eq!(upstox.asked("/history/").len(), 3);
    let problem = history(&mut plugin, "1s", OPEN, OPEN + 60).unwrap_err();
    assert!(problem.contains("no bars of a second"), "{problem}");
}

#[test]
fn today_comes_from_its_own_address() {
    let today = (now() + INDIA).div_euclid(DAY) * DAY - INDIA;
    let upstox = Upstox::start(Play::default());
    let mut plugin = Plugin::logged_in(&upstox, &folder());
    history(&mut plugin, "1m", today - 60, today + 60).unwrap();
    let asked = upstox.asked("/history/");
    assert_eq!(asked.len(), 2);
    assert_eq!(
        asked[0],
        "/history/intraday/NSE_EQ%7CINE002A01018/minutes/1"
    );
    assert!(
        asked[1].starts_with(&format!("{PATH}minutes/1/")),
        "{asked:?}"
    );
    // Only today, and only before today.
    history(&mut plugin, "1m", today, today + 60).unwrap();
    assert_eq!(upstox.asked("/history/intraday/").len(), 2);
    history(&mut plugin, "1m", today - 60, today).unwrap();
    assert_eq!(upstox.asked("/history/intraday/").len(), 2);
    assert_eq!(upstox.asked("/history/").len(), 4);
}

#[test]
fn days_go_back_as_long_as_there_are_any() {
    let upstox = Upstox::start(Play {
        history: Box::new(|wanted| {
            let time = ["2026-12-23T00:00:00+05:30", "2016-12-26T00:00:00+05:30"];
            match wanted.ends_with("/2026-12-24/2016-12-25") {
                true => (200, candles(&time)),
                false => (200, candles(&[])),
            }
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&upstox, &folder());
    // As the app asks for all days: until a midnight in India.
    let midnight = OPEN - 33_300 + DAY;
    let bars = history(&mut plugin, "1d", 0, midnight).unwrap();
    assert_eq!(bars.len(), 2);
    assert_eq!(bars[1], midnight - 2 * DAY);
    let asked = upstox.asked("/history/");
    let parts = ["2026-12-24/2016-12-25", "2016-12-24/2006-12-25"];
    // Ten years without a day: the share was not listed then.
    assert_eq!(asked, parts.map(|part| format!("{PATH}days/1/{part}")));
}

#[test]
fn history_that_does_not_come_says_why() {
    let (upstox, folder) = (Upstox::start(Play::default()), folder());
    let mut plugin = Plugin::logged_in(&upstox, &folder);
    assert_eq!(history(&mut plugin, "1m", OPEN, OPEN + 60), Ok(Vec::new()));
    upstox.play().history = Box::new(|_| {
        (
            400,
            wrong("UDAPI100036", "Invalid input made-up.token.of-nobody"),
        )
    });
    let problem = history(&mut plugin, "1m", OPEN, OPEN + 60).unwrap_err();
    assert_eq!(problem, "Upstox refused the request (HTTP 400).");
    upstox.play().history = Box::new(|_| (400, wrong("UDAPI100036", "Invalid input")));
    let problem = history(&mut plugin, "1m", OPEN, OPEN + 60).unwrap_err();
    assert!(
        problem.ends_with("It says: Invalid input UDAPI100036"),
        "{problem}"
    );
    upstox.play().history = Box::new(|_| (200, "Something else".to_string()));
    let problem = history(&mut plugin, "1m", OPEN, OPEN + 60).unwrap_err();
    assert!(problem.contains("another form"), "{problem}");
    plugin.say(&question("NSE:NOTHING", "1m", OPEN, OPEN + 60));
    let BrokerMessageV1::Failed { message, .. } = plugin.next() else {
        panic!("not refused");
    };
    assert_eq!(message, "Upstox does not have NSE:NOTHING.");
    upstox.play().token = "another";
    let problem = history(&mut plugin, "1m", OPEN, OPEN + 60).unwrap_err();
    assert!(problem.contains("does not accept"), "{problem}");
}

#[test]
fn after_too_many_requests_it_waits_and_gives_up_in_time() {
    let count = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&count);
    let upstox = Upstox::start(Play {
        history: Box::new(move |_| match counted.fetch_add(1, Ordering::SeqCst) {
            1 => (200, candles(&[])),
            _ => (429, wrong("UDAPI10005", "Too Many Request Sent")),
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&upstox, &folder());
    let start = Instant::now();
    assert_eq!(history(&mut plugin, "1m", OPEN, OPEN + 60), Ok(Vec::new()));
    assert!(start.elapsed() >= Duration::from_secs(5));
    let problem = history(&mut plugin, "1m", OPEN, OPEN + 60).unwrap_err();
    assert!(problem.contains("too many requests"), "{problem}");
    // It asked only some times, with longer and longer pauses.
    assert!(count.load(Ordering::SeqCst) <= 6);
}

#[test]
fn prices_do_not_wait_for_a_pause_that_is_too_long() {
    let upstox = Upstox::start(Play {
        history: Box::new(|_| (429, wrong("UDAPI10005", "Too Many Request Sent"))),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&upstox, &folder());
    let problem = history(&mut plugin, "1m", OPEN, OPEN + 60).unwrap_err();
    assert!(problem.contains("too many requests"), "{problem}");
    // The pause goes on for longer than the app waits for prices: 10 seconds.
    let addresses = upstox.asked("/authorize").len();
    plugin.start_prices("NSE:RELIANCE");
    let problem = plugin.break_reason(3);
    assert!(problem.contains("too many requests"), "{problem}");
    // Upstox is left alone meanwhile.
    assert_eq!(upstox.asked("/authorize").len(), addresses);
}

#[test]
fn prices_go_on_while_the_past_is_loaded() {
    let upstox = Upstox::start(Play {
        live: Arc::new(|socket| {
            for round in 1.. {
                let price = values(LIVE, &[(RELIANCE, 1234.05, round * 100, now_ms())]);
                if !say(socket, price) {
                    return;
                }
                thread::sleep(Duration::from_millis(100));
            }
        }),
        history: Box::new(|_| {
            thread::sleep(Duration::from_millis(1_500));
            (200, candles(&["2026-12-24T09:15:00+05:30"]))
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&upstox, &folder());
    plugin.start_prices("NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let _ = plugin.next_prices();
    plugin.say(&question("NSE:RELIANCE", "1m", OPEN, OPEN + 60));
    let mut prices = 0;
    loop {
        match plugin.next() {
            BrokerMessageV1::Prices { .. } => prices += 1,
            BrokerMessageV1::Bars { bars, .. } => {
                assert_eq!(bars.len(), 1);
                break;
            }
            other => panic!("{other:?}"),
        }
    }
    assert!(prices >= 5, "{prices} prices came meanwhile");
}
