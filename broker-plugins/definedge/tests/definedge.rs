//! The plugin with a simulated Definedge. The real one is not used here.

mod support;

use std::fs;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use eod_broker_kit::broker::BrokerMessageV1;
use support::{now, packed, read, say, stay, Definedge, Live, Play, Plugin};
use support::{CODE, LIST, SECRET, SESSION, TOKEN};
use tempfile::TempDir;

const STOP: &str = r#"{"type":"stop"}"#;
const DAY: i64 = 86_400;

fn folder() -> TempDir {
    TempDir::new().unwrap()
}

/// Sends the lines and stays.
fn says(lines: &[String]) -> Live {
    let lines = lines.to_vec();
    Arc::new(move |socket| {
        lines.iter().for_each(|line| assert!(say(socket, line)));
        stay(socket);
    })
}

fn kept(plugin: &Plugin) -> Vec<(String, String)> {
    let mut kept = Vec::new();
    loop {
        match plugin.next() {
            BrokerMessageV1::SaveSecret { name, value } => {
                kept.push((name, value.reveal().to_string()));
            }
            BrokerMessageV1::LoginState {
                logged_in,
                ends_at_us,
                ..
            } => {
                assert!(logged_in);
                let left = ends_at_us.unwrap() / 1_000_000 - now();
                assert!((1..=DAY).contains(&left), "{left}");
                return kept;
            }
            other => panic!("{other:?}"),
        }
    }
}

#[test]
fn live_prices_count_until_the_last_closing_price_is_there() {
    let (definedge, folder) = (Definedge::start(Play::default()), folder());
    let mut plugin = Plugin::start(&definedge, &folder);
    plugin.say(r#"{"type":"hello","contractVersion":1}"#);
    let BrokerMessageV1::Ready(ready) = plugin.next() else {
        panic!("no first answer")
    };
    assert!(ready.check().is_ok());
    let hours = ready.trading_hours.iter();
    let hours: Vec<_> = hours
        .map(|one| (one.exchange.as_str(), one.start_minute, one.end_minute))
        .collect();
    // 09:15 to 15:45, and shares of BSE to 16:00.
    let expected = [
        ("NSE", 555, 945),
        ("BSE", 555, 960),
        ("NSE_INDEX", 555, 945),
        ("BSE_INDEX", 555, 945),
        ("NFO", 555, 945),
        ("BFO", 555, 945),
        // The evening of MCX, in winter.
        ("MCX", 540, 1_435),
    ];
    assert_eq!(hours, expected);
}

#[test]
fn a_login_asks_for_the_one_time_password_and_is_kept() {
    let (definedge, folder) = (Definedge::start(Play::default()), folder());
    let mut plugin = Plugin::start(&definedge, &folder);
    plugin.log_in(&format!(" {TOKEN} "), SECRET, false);
    plugin.type_code(Some(" 424242 "));
    let all = kept(&plugin);
    let names: Vec<_> = all.iter().map(|(name, _)| name.as_str()).collect();
    assert_eq!(names, ["apiSecret", "apiToken", "session"]);
    assert_eq!((all[0].1.as_str(), all[1].1.as_str()), (SECRET, TOKEN));
    assert!(all[2].1.contains(SESSION));
    // The next morning, only the one-time password is typed.
    let mut plugin = Plugin::start(&definedge, &folder);
    plugin.log_in("", "", true);
    plugin.type_code(Some(CODE));
    assert_eq!(kept(&plugin).len(), 3);
    // Nothing secret is in a file, and the list came only once.
    for file in fs::read_dir(folder.path()).unwrap() {
        let text = fs::read_to_string(file.unwrap().path()).unwrap();
        assert!(!text.contains("made-up"), "{text}");
    }
    assert_eq!(definedge.asked("/allmaster.zip").len(), 1);
}

#[test]
fn a_login_that_does_not_work_says_why() {
    let (definedge, folder) = (Definedge::start(Play::default()), folder());
    let mut plugin = Plugin::start(&definedge, &folder);
    plugin.log_in(TOKEN, "", false);
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("Fill in both"), "{problem}");
    plugin.log_in(TOKEN, "two words", false);
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("Copy it again"), "{problem}");
    plugin.log_in(TOKEN, "another", false);
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("token and secret (HTTP 400)"), "{problem}");
    plugin.log_in(TOKEN, SECRET, false);
    plugin.type_code(Some("000000"));
    let problem = plugin.login_problem().unwrap();
    assert!(
        problem.contains("one-time password (HTTP 401)"),
        "{problem}"
    );
    assert!(problem.ends_with("It says: Invalid OTP"), "{problem}");
    plugin.log_in(TOKEN, SECRET, false);
    plugin.type_code(None);
    assert_eq!(plugin.login_problem().unwrap(), "The login was cancelled.");
}

#[test]
fn a_kept_login_is_used_as_long_as_it_is_good() {
    let (definedge, folder) = (Definedge::start(Play::default()), folder());
    let mut plugin = Plugin::logged_in(&definedge, &folder);
    // After 5:30, nothing is asked at Definedge.
    let before = definedge.asked("/").len();
    plugin.log_in_again(now() - 1);
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("5:30 in the morning"), "{problem}");
    assert_eq!(definedge.asked("/").len(), before);
    // Another program has logged in.
    definedge.play().session = "another";
    plugin.log_in_again(now() + 3_600);
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("in another program"), "{problem}");
    plugin.say(r#"{"type":"login","saved":{"session":"{}"}}"#);
    assert_eq!(plugin.login_problem().unwrap(), "Log in again.");
}

#[test]
fn symbols_have_an_exchange_and_are_never_similar_ones() {
    let (definedge, folder) = (Definedge::start(Play::default()), folder());
    let mut plugin = Plugin::logged_in(&definedge, &folder);
    let asked = "NSE:RELIANCE BSE:RELIANCE NSE:M&M NSE_INDEX:NIFTY BSE_INDEX:SENSEX NSE:NIFTY BSE:M&M NSE:RELIANC";
    let found = plugin.find(asked).unwrap();
    let names: Vec<_> = found.iter().map(|one| one.name.as_deref()).collect();
    let known = ["NSE|2885", "BSE|500325", "NSE|2031", "NSE|26000", "BSE|1"].map(Some);
    assert_eq!(names[..5], known);
    assert_eq!(names[5..], [None; 3]);
    assert!(found.iter().all(|one| one.known == one.name.is_some()));
}

#[test]
fn the_list_is_given_without_a_login_and_a_code_counts() {
    let time = now() - 5;
    let definedge = Definedge::start(Play {
        live: says(&[format!(
            r#"{{"t":"tf","e":"NSE","tk":"26000","lp":"26001.15","v":"7","ft":"{time}"}}"#
        )]),
        ..Play::default()
    });
    let folder = folder();
    let mut plugin = Plugin::start(&definedge, &folder);
    plugin.say(r#"{"type":"listSymbols","requestId":3,"kinds":["share","index","call"]}"#);
    let BrokerMessageV1::SymbolList { symbols, more, .. } = plugin.next() else {
        panic!("no list");
    };
    let codes: Vec<_> = symbols.iter().map(|one| one.code.as_str()).collect();
    let all = ["NSE|2885", "BSE|500325", "NSE|2031", "NSE|26000", "BSE|1"];
    assert_eq!((codes.as_slice(), more), (all.as_slice(), false));
    // An index that was imported from AmiBroker as `NSE:NIFTY`.
    let mut plugin = Plugin::logged_in(&definedge, &folder);
    let linked = r#"{"exchange":"NSE","symbol":"NIFTY","code":"NSE|26000"}"#;
    plugin.say(&format!(r#"{{"type":"startPrices","symbols":[{linked}]}}"#));
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let price = plugin.next_price();
    // It is an index at Definedge, so it has no volume.
    assert_eq!((price.price.as_str(), price.volume), ("26001.15", None));
}

#[test]
fn a_contract_is_found_by_its_name_and_has_prices_with_a_volume() {
    let time = now() - 5;
    let definedge = Definedge::start(Play {
        live: says(&[format!(
            r#"{{"t":"tf","e":"NFO","tk":"48757","lp":"1301.50","v":"4500","ft":"{time}"}}"#
        )]),
        ..Play::default()
    });
    let folder = folder();
    let mut plugin = Plugin::logged_in(&definedge, &folder);
    let asked = "NFO:RELIANCE-28JAN2027-FUT NFO:RELIANCE-25FEB2027-FUT NFO:RELIANCE";
    let found = plugin.find(asked).unwrap();
    let names: Vec<_> = found.iter().map(|one| one.name.as_deref()).collect();
    assert_eq!(names, [Some("NFO|48757"), None, None]);
    plugin.start_prices("NFO:RELIANCE-28JAN2027-FUT");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let price = plugin.next_price();
    assert_eq!(
        (price.price.as_str(), price.volume),
        ("1301.50", Some(4_500))
    );
}

#[test]
fn an_older_list_helps_for_some_days() {
    let definedge = Definedge::start(Play {
        list: None,
        ..Play::default()
    });
    let folder = folder();
    let mut plugin = Plugin::logged_in(&definedge, &folder);
    let problem = plugin.find("NSE:RELIANCE").unwrap_err();
    assert!(problem.contains("not there (HTTP 503)"), "{problem}");
    let old = |days: i64| {
        let text = format!("4 {}\n{LIST}", now() - days * DAY);
        fs::write(folder.path().join("symbols.csv"), text).unwrap();
    };
    old(5);
    let mut plugin = Plugin::logged_in(&definedge, &folder);
    assert!(plugin.find("NSE:RELIANCE").is_err());
    old(2);
    let mut plugin = Plugin::logged_in(&definedge, &folder);
    let before = definedge.asked("/allmaster.zip").len();
    assert!(plugin.find("NSE:RELIANCE NSE:M&M BSE:RELIANCE").unwrap()[2].known);
    // Not once for each symbol.
    assert_eq!(definedge.asked("/allmaster.zip").len(), before + 1);
    plugin.start_prices("NSE:RELIANCE");
    let BrokerMessageV1::Log { message, .. } = plugin.next() else {
        panic!("no note");
    };
    assert!(message.contains("of an earlier day"), "{message}");
    // The new one takes its place.
    definedge.play().list = Some(packed(&LIST.replace("2885", "2886")));
    let mut plugin = Plugin::logged_in(&definedge, &folder);
    let found = plugin.find("NSE:RELIANCE").unwrap();
    assert_eq!(found[0].name.as_deref(), Some("NSE|2886"));
}

#[test]
fn live_prices_come_with_their_own_time_and_volume() {
    let time = now() - 5;
    let definedge = Definedge::start(Play {
        live: says(&[
            // The last known one, which can be old.
            format!(
                r#"{{"t":"tk","e":"NSE","tk":"2885","ts":"RELIANCE-EQ","lp":"1230.00","v":"100","ft":"{}"}}"#,
                time - 50_000
            ),
            r#"{"t":"tf","e":"NSE","tk":"2885","bp1":"1229.95"}"#.to_string(),
            "no JSON".to_string(),
            r#"{"t":"later"}"#.to_string(),
            format!(r#"{{"t":"tf","e":"NSE","tk":"2885","lp":"1234.05","v":"150","ft":"{time}"}}"#),
            format!(r#"{{"t":"tk","e":"BSE","tk":"500325","lp":"1231.00","v":"7","ft":"{time}"}}"#),
            r#"{"t":"tf","e":"BSE","tk":"500325","v":"9"}"#.to_string(),
            format!(r#"{{"t":"tf","e":"NSE","tk":"26000","lp":"26001.15","ft":"{time}"}}"#),
        ]),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&definedge, &folder());
    plugin.start_prices("NSE:RELIANCE NSE_INDEX:NIFTY BSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let next = || {
        let price = plugin.next_price();
        assert_eq!(price.time_us, time * 1_000_000);
        (price.symbol, price.price, price.volume)
    };
    assert_eq!(next(), (0, "1234.05".to_string(), Some(150)));
    assert_eq!(next(), (2, "1231.00".to_string(), Some(9)));
    assert_eq!(next(), (1, "26001.15".to_string(), None));
    let asked = definedge.asked("live ");
    assert_eq!(asked, ["live NSE|2885#NSE|26000#BSE|500325"]);
    // The answer to a ping is a sign of life.
    assert_eq!(plugin.next_within(12), BrokerMessageV1::Alive);
    let stop = Instant::now();
    plugin.say(r#"{"type":"stopPrices"}"#);
    let BrokerMessageV1::Disconnected { .. } = plugin.next() else {
        panic!("not stopped");
    };
    // Definedge allows one connection, so the old one is closed.
    let until = stop + Duration::from_secs(1);
    while definedge.open.load(Ordering::SeqCst) != 0 {
        assert!(Instant::now() < until, "still open");
        thread::sleep(Duration::from_millis(20));
    }
    assert!(plugin.ends(Some(STOP)));
}

#[test]
fn a_price_with_a_wrong_time_is_left_out_and_said_once() {
    let ahead = now() + 19_800;
    let definedge = Definedge::start(Play {
        live: says(&[
            format!(r#"{{"t":"tf","e":"NSE","tk":"2885","lp":"1234.05","ft":"{ahead}"}}"#),
            format!(r#"{{"t":"tf","e":"NSE","tk":"2885","lp":"1234.10","ft":"{ahead}"}}"#),
            r#"{"t":"tf","e":"NSE","tk":"2031","lp":"3100.50"}"#.to_string(),
        ]),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&definedge, &folder());
    plugin.start_prices("NSE:RELIANCE NSE:M&M");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    for text in ["ahead of this PC", "without a time"] {
        let BrokerMessageV1::Log { message, .. } = plugin.next() else {
            panic!("no note");
        };
        assert!(message.contains(text), "{message}");
    }
    assert!(plugin.is_silent_for(Duration::from_secs(1)));
}

#[test]
fn a_break_is_said_and_not_repaired_here() {
    let definedge = Definedge::start(Play {
        live: Arc::new(|socket| {
            let _ = socket.close(None);
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&definedge, &folder());
    plugin.start_prices("NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let BrokerMessageV1::Disconnected { reason } = plugin.next() else {
        panic!("no break");
    };
    assert!(reason.contains("ended the connection"), "{reason}");
    // The network is gone in the middle.
    definedge.play().live = Arc::new(|_| {});
    plugin.start_prices("NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let BrokerMessageV1::Disconnected { .. } = plugin.next() else {
        panic!("no break");
    };
    assert!(plugin.is_silent_for(Duration::from_secs(1)));
    assert_eq!(definedge.asked("live ").len(), 2);
}

#[test]
fn a_connection_that_hangs_is_given_up() {
    let definedge = Definedge::start(Play {
        hangs: true,
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&definedge, &folder());
    plugin.start_prices("NSE:RELIANCE");
    let BrokerMessageV1::Disconnected { reason } = plugin.next() else {
        panic!("not given up");
    };
    assert!(reason.contains("did not answer to the login"), "{reason}");
    // It stands, and then not even a ping is answered.
    {
        let mut play = definedge.play();
        play.hangs = false;
        play.live = Arc::new(|_| thread::sleep(Duration::from_secs(60)));
    }
    plugin.start_prices("NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let BrokerMessageV1::Disconnected { reason } = plugin.next_within(35) else {
        panic!("not given up");
    };
    assert!(reason.contains("no sign of life"), "{reason}");
}

#[test]
fn a_login_that_another_program_ended_is_said() {
    let (definedge, folder) = (Definedge::start(Play::default()), folder());
    let mut plugin = Plugin::logged_in(&definedge, &folder);
    definedge.play().session = "another";
    plugin.start_prices("NSE:RELIANCE");
    let problem = plugin.login_problem().unwrap();
    assert!(problem.contains("in another program"), "{problem}");
}

#[test]
fn it_ends_in_time_also_while_it_waits() {
    let definedge = Definedge::start(Play {
        hangs: true,
        ..Play::default()
    });
    let folder = folder();
    let mut plugin = Plugin::logged_in(&definedge, &folder);
    plugin.start_prices("NSE:RELIANCE");
    thread::sleep(Duration::from_millis(500));
    assert!(plugin.ends(Some(STOP)));
    // The app is gone while the one-time password is waited for.
    let mut plugin = Plugin::start(&definedge, &folder);
    plugin.log_in(TOKEN, SECRET, false);
    let BrokerMessageV1::Ask { .. } = plugin.next() else {
        panic!("no question");
    };
    assert!(plugin.ends(None));
}

#[test]
fn five_hundred_symbols_are_asked_for_in_groups() {
    let mut list = LIST.to_string();
    let mut symbols = Vec::new();
    for number in 0..500 {
        list += &format!(
            "NSE,{},SHARE{number},SHARE{number}-EQ,EQ,01011980,5,1,EQ,0,2,1,,1.000000,\n",
            50_000 + number
        );
        symbols.push(format!("NSE:SHARE{number}"));
    }
    let time = now();
    let definedge = Definedge::start(Play {
        list: Some(packed(&list)),
        live: Arc::new(move |socket| {
            // The first group was read already.
            for _ in 0..4 {
                let group = read(socket).unwrap()["k"].as_str().unwrap().to_string();
                assert_eq!(group.split('#').count(), 100);
            }
            for number in 0..500 {
                let token = 50_000 + number;
                say(
                    socket,
                    &format!(
                        r#"{{"t":"tf","e":"NSE","tk":"{token}","lp":"{}.5","v":"1","ft":"{time}"}}"#,
                        number + 1
                    ),
                );
            }
            stay(socket);
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&definedge, &folder());
    plugin.start_prices(&symbols.join(" "));
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    for number in 0..500 {
        let price = plugin.next_price();
        assert_eq!(price.symbol, number);
        assert_eq!(price.price, format!("{}.5", number + 1));
    }
    plugin.start_prices(&(symbols.join(" ") + " NSE:RELIANCE"));
    let BrokerMessageV1::Disconnected { .. } = plugin.next() else {
        panic!("the old line goes on");
    };
    let BrokerMessageV1::Failed { message, .. } = plugin.next() else {
        panic!("not refused");
    };
    assert!(message.contains("allows 500"), "{message}");
}

/// Asks for past bars of RELIANCE on NSE.
fn history(plugin: &mut Plugin, size: &str, from: i64, to: i64) -> Result<Vec<i64>, String> {
    plugin.say(&format!(
        r#"{{"type":"history","requestId":7,"symbol":{{"exchange":"NSE","symbol":"RELIANCE"}},"size":"{size}","fromUs":{},"toUs":{}}}"#,
        from * 1_000_000,
        to * 1_000_000
    ));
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

#[test]
fn history_keeps_to_the_period_and_the_limits() {
    let definedge = Definedge::start(Play {
        history: Box::new(|_| {
            let lines = [
                "241220260916",
                "241220260914",
                "241220260915",
                "wrong",
                "241220260917",
            ];
            let bars = lines.map(|time| format!("{time},1234.05,1236,1233.5,1235.15,900\r\n"));
            (200, bars.concat())
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&definedge, &folder());
    // In order, and without the minutes before and after.
    let bars = history(&mut plugin, "1m", OPEN, OPEN + 120).unwrap();
    assert_eq!(bars, [OPEN, OPEN + 60]);
    let asked = definedge.asked("/history/");
    assert_eq!(
        asked,
        ["/history/NSE/2885/minute/241220260915/241220260916"]
    );
    // A year is asked for as a whole, in parts of 60 days. No limit is ours.
    let (now, before) = (now(), Instant::now());
    history(&mut plugin, "1m", now - 365 * DAY, now).unwrap();
    assert_eq!(definedge.asked("/history/").len(), 1 + 7);
    assert!(before.elapsed() >= Duration::from_millis(700));
    // Days are one question, however many years. Each starts at midnight.
    let years = history(&mut plugin, "1d", now - 30 * 365 * DAY, now + DAY).unwrap();
    let asked = definedge.asked("/history/NSE/2885/day/");
    assert_eq!((years, asked.len()), (vec![OPEN - 33_300], 1));
}

#[test]
fn ticks_come_as_bars_of_one_second() {
    let definedge = Definedge::start(Play {
        history: Box::new(|wanted| {
            // It has today's session only.
            if wanted != "NSE/2885/tick/241220260000/241220260916" {
                return (400, "No data".to_string());
            }
            let tick = |after: i64, price: &str, quantity: u32| {
                format!("{},{price},{quantity},0\n", OPEN + after)
            };
            let ticks = [
                tick(0, "1234.05", 10),
                tick(0, "1236", 5),
                tick(0, "1235.15", 1),
                tick(3, "1235", 2),
                tick(120, "1235", 2),
            ];
            (200, ticks.concat())
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&definedge, &folder());
    let bars = history(&mut plugin, "1s", OPEN - DAY, OPEN + 120).unwrap();
    assert_eq!(bars, [OPEN, OPEN + 3]);
    let asked = definedge.asked("/history/");
    assert_eq!(asked.len(), 2, "{asked:?}");
    assert_eq!(asked[0], "/history/NSE/2885/tick/231220260915/241220260916");
}

#[test]
fn a_future_has_no_ticks_of_the_contract_before() {
    let definedge = Definedge::start(Play {
        history: Box::new(|_| (200, format!("{OPEN},1,1,1\n"))),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&definedge, &folder());
    // Its series began before the contract of December had ended.
    plugin.say(&format!(
        r#"{{"type":"history","requestId":7,"symbol":{{"exchange":"NFO","symbol":"RELIANCE-28JAN2027-FUT"}},"size":"1s","fromUs":{},"toUs":{}}}"#,
        OPEN * 1_000_000,
        (OPEN + 60) * 1_000_000
    ));
    let BrokerMessageV1::Bars { bars, .. } = plugin.next() else {
        panic!("no bars");
    };
    assert!(bars.is_empty(), "{bars:?}");
    assert!(definedge.asked("/history/").is_empty());
}

#[test]
fn history_that_does_not_come_says_why() {
    let (definedge, folder) = (Definedge::start(Play::default()), folder());
    let mut plugin = Plugin::logged_in(&definedge, &folder);
    assert_eq!(history(&mut plugin, "1m", OPEN, OPEN + 60), Ok(Vec::new()));
    definedge.play().history = Box::new(|_| (400, "Wrong period".to_string()));
    let problem = history(&mut plugin, "1m", OPEN, OPEN + 60).unwrap_err();
    assert!(problem.contains("(HTTP 400)"), "{problem}");
    definedge.play().history = Box::new(|_| (200, "Something else".to_string()));
    let problem = history(&mut plugin, "1m", OPEN, OPEN + 60).unwrap_err();
    assert!(problem.contains("another form"), "{problem}");
    definedge.play().session = "another";
    let problem = history(&mut plugin, "1m", OPEN, OPEN + 60).unwrap_err();
    assert!(problem.contains("in another program"), "{problem}");
}

#[test]
fn after_too_many_requests_it_waits_and_gives_up_in_time() {
    let count = std::sync::atomic::AtomicUsize::new(0);
    let definedge = Definedge::start(Play {
        history: Box::new(move |_| match count.fetch_add(1, Ordering::SeqCst) {
            0 => (429, String::new()),
            1 => (204, String::new()),
            _ => (429, String::new()),
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&definedge, &folder());
    let start = Instant::now();
    assert_eq!(history(&mut plugin, "1m", OPEN, OPEN + 60), Ok(Vec::new()));
    assert!(start.elapsed() >= Duration::from_secs(5));
    let problem = history(&mut plugin, "1m", OPEN, OPEN + 60).unwrap_err();
    assert!(problem.contains("too many requests"), "{problem}");
}

#[test]
fn prices_go_on_while_the_past_is_loaded() {
    let definedge = Definedge::start(Play {
        live: Arc::new(|socket| {
            for round in 1.. {
                let (volume, time) = (round * 100, now());
                let price = format!(
                    r#"{{"t":"tf","e":"NSE","tk":"2885","lp":"1234.05","v":"{volume}","ft":"{time}"}}"#
                );
                if !say(socket, &price) {
                    return;
                }
                thread::sleep(Duration::from_millis(100));
            }
        }),
        history: Box::new(|_| {
            thread::sleep(Duration::from_millis(1_500));
            (200, "241220260915,1,1,1,1,1\n".to_string())
        }),
        ..Play::default()
    });
    let mut plugin = Plugin::logged_in(&definedge, &folder());
    plugin.start_prices("NSE:RELIANCE");
    assert_eq!(plugin.next(), BrokerMessageV1::Connected);
    let _ = plugin.next_price();
    plugin.say(&format!(
        r#"{{"type":"history","requestId":7,"symbol":{{"exchange":"NSE","symbol":"RELIANCE"}},"size":"1m","fromUs":{},"toUs":{}}}"#,
        OPEN * 1_000_000,
        (OPEN + 60) * 1_000_000
    ));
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
