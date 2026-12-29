//! The sample broker as the app uses it: installed, approved, switched on,
//! started, logged in, asked, and stopped.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use eod_broker_host::{
    BrokerEnd, BrokerEvent, BrokerPackage, BrokerProcess, BrokerStore, BrokerTimes,
};
use eod_plugin_sdk::broker::{
    price_from_text, BrokerBarSizeV1, BrokerBarV1, BrokerMessageV1, BrokerOfferV1, BrokerPriceV1,
    BrokerSecretV1, BrokerSymbolKindV1, BrokerSymbolV1, BrokerValuesV1, HostMessageV1,
};
use tempfile::TempDir;

const MINUTE_US: i64 = 60_000_000;

struct Running {
    broker: Option<BrokerProcess>,
    _folder: TempDir,
}

fn start() -> Running {
    let folder = TempDir::new().unwrap();
    let picked = folder.path().join("picked");
    fs::create_dir(&picked).unwrap();
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR")).join("broker.json");
    fs::copy(manifest, picked.join("broker.json")).unwrap();
    let program = Path::new(env!("CARGO_BIN_EXE_eod-broker-sample"));
    fs::copy(program, picked.join(program.file_name().unwrap())).unwrap();

    let package = BrokerPackage::read(&picked).unwrap();
    assert!(!package.manifest().offers(BrokerOfferV1::Trading));
    let store = BrokerStore::new(folder.path().join("brokers"));
    store.install(&package).unwrap();
    store.set_on(true).unwrap();
    store.set_enabled("sample", true).unwrap();
    let broker =
        BrokerProcess::start(&store.open("sample").unwrap(), BrokerTimes::default()).unwrap();
    Running {
        broker: Some(broker),
        _folder: folder,
    }
}

impl Running {
    fn say(&self, message: HostMessageV1) {
        self.broker.as_ref().unwrap().send(&message).unwrap();
    }

    fn hear(&self) -> BrokerMessageV1 {
        match self
            .broker
            .as_ref()
            .unwrap()
            .next_event(Duration::from_secs(10))
        {
            Some(BrokerEvent::Message(message)) => message,
            other => panic!("{other:?}"),
        }
    }

    fn log_in(&self, user: &str, pin: &str) {
        self.say(HostMessageV1::Login {
            values: values(&[("user", user), ("pin", pin)]),
            saved: BTreeMap::new(),
        });
    }

    /// Whether it is logged in now, and the values it wants to keep.
    fn login_state(&self) -> (bool, Option<String>, BrokerValuesV1) {
        let mut kept = BTreeMap::new();
        loop {
            match self.hear() {
                BrokerMessageV1::SaveSecret { name, value } => {
                    kept.insert(name, value);
                }
                BrokerMessageV1::LoginState {
                    logged_in, problem, ..
                } => return (logged_in, problem, kept),
                BrokerMessageV1::DeleteSecret { .. } | BrokerMessageV1::Disconnected { .. } => {}
                other => panic!("{other:?}"),
            }
        }
    }

    fn prices(&self) -> Vec<BrokerPriceV1> {
        loop {
            match self.hear() {
                BrokerMessageV1::Prices { prices } => return prices,
                BrokerMessageV1::Connected | BrokerMessageV1::Log { .. } => {}
                other => panic!("{other:?}"),
            }
        }
    }

    fn history(&self, symbol: &str, size: BrokerBarSizeV1, from: i64, to: i64) -> Vec<BrokerBarV1> {
        self.say(HostMessageV1::History {
            request_id: 7,
            symbol: sample(symbol),
            size,
            from_us: from,
            to_us: to,
        });
        let mut all = Vec::new();
        loop {
            match self.hear() {
                BrokerMessageV1::Bars {
                    request_id: 7,
                    bars,
                    more,
                } => {
                    all.extend(bars);
                    if !more {
                        return all;
                    }
                }
                other => panic!("{other:?}"),
            }
        }
    }

    fn stop(mut self) -> BrokerEnd {
        self.broker.take().unwrap().stop()
    }
}

fn values(values: &[(&str, &str)]) -> BrokerValuesV1 {
    values
        .iter()
        .map(|(name, value)| ((*name).to_string(), BrokerSecretV1::new(*value)))
        .collect()
}

fn sample(symbol: &str) -> BrokerSymbolV1 {
    BrokerSymbolV1::new("SAMPLE", symbol)
}

fn now_us() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_micros() as i64
}

#[test]
fn a_login_works_is_refused_asks_and_is_kept() {
    let broker = start();
    assert_eq!(
        broker.broker.as_ref().unwrap().ready().login_fields.len(),
        2
    );
    broker.say(HostMessageV1::StartPrices {
        symbols: vec![sample("S0001")],
    });
    assert!(
        matches!(broker.hear(), BrokerMessageV1::Failed { message, .. } if message.contains("Log in"))
    );

    broker.log_in("someone", "0000");
    let (logged_in, problem, kept) = broker.login_state();
    assert!(!logged_in && problem.is_some() && kept.is_empty());

    broker.log_in("otp", "1");
    let BrokerMessageV1::Ask { request_id, fields } = broker.hear() else {
        panic!("no question")
    };
    assert!(fields[0].secret);
    broker.say(HostMessageV1::Answer {
        request_id,
        values: Some(values(&[("code", "123456")])),
    });
    let (logged_in, _, kept) = broker.login_state();
    assert!(logged_in);

    broker.say(HostMessageV1::Logout);
    assert!(!broker.login_state().0);
    // What it kept is enough the next time.
    broker.say(HostMessageV1::Login {
        values: BTreeMap::new(),
        saved: kept,
    });
    assert!(broker.login_state().0);
    assert_eq!(broker.stop(), BrokerEnd::ByItself);
}

#[test]
fn only_exact_names_are_known() {
    let broker = start();
    let mut other = sample("S0001");
    other.exchange = "NSE".to_string();
    let mut symbols: Vec<_> = [
        "S0001",
        "S2000",
        "SAMPLEINDEX",
        "S1",
        "S0000",
        "S2001",
        "s0001",
        "S0001 ",
    ]
    .map(sample)
    .into();
    symbols.push(other);
    broker.say(HostMessageV1::FindSymbols {
        request_id: 3,
        symbols: symbols.clone(),
    });
    let BrokerMessageV1::Symbols {
        request_id: 3,
        symbols: found,
    } = broker.hear()
    else {
        panic!("no answer")
    };
    assert_eq!(found.len(), symbols.len());
    for (place, (asked, found)) in symbols.iter().zip(&found).enumerate() {
        assert_eq!(
            (&asked.exchange, &asked.symbol),
            (&found.exchange, &found.symbol)
        );
        assert_eq!(found.known, place < 3, "{asked:?}");
    }
}

#[test]
fn live_prices_come_and_agree_with_the_history() {
    let broker = start();
    broker.log_in("someone", "1");
    assert!(broker.login_state().0);
    broker.say(HostMessageV1::StartPrices {
        symbols: vec![sample("S0042"), sample("SAMPLEINDEX")],
    });
    let first = broker.prices();
    let second = broker.prices();
    assert_eq!(first.len(), 2);
    assert!(first[1].volume.is_none(), "an index has no volume");
    assert!((now_us() - second[0].time_us).abs() < 5_000_000);
    assert!(second[0].time_us > first[0].time_us);

    broker.say(HostMessageV1::StopPrices);
    while !matches!(broker.hear(), BrokerMessageV1::Disconnected { .. }) {}
    let minute = first[0].time_us / MINUTE_US * MINUTE_US;
    let bars = broker.history("S0042", BrokerBarSizeV1::Minute, minute, minute + 1);
    let price = price_from_text(&first[0].price).unwrap();
    assert_eq!(bars.len(), 1);
    assert!(price_from_text(&bars[0].low).unwrap() <= price);
    assert!(price_from_text(&bars[0].high).unwrap() >= price);
}

#[test]
fn a_long_history_comes_in_parts_without_a_hole() {
    let broker = start();
    broker.log_in("someone", "1");
    broker.login_state();
    let to = now_us() / MINUTE_US * MINUTE_US - MINUTE_US;
    let from = to - 6_000 * MINUTE_US;
    let bars = broker.history("S0001", BrokerBarSizeV1::Minute, from, to);
    assert_eq!(bars.len(), 6_000);
    assert_eq!(bars[0].time_us, from);
    assert!(bars
        .windows(2)
        .all(|pair| pair[1].time_us - pair[0].time_us == MINUTE_US));
    assert_eq!(
        broker
            .history("S0001", BrokerBarSizeV1::Day, 0, 3 * 24 * 60 * MINUTE_US)
            .len(),
        2
    );
    let seconds = broker.history("S0001", BrokerBarSizeV1::Second, to, to + MINUTE_US);
    assert_eq!(seconds.len(), 60);
    assert!(broker
        .history("S0001", BrokerBarSizeV1::Minute, to, from)
        .is_empty());
}

#[test]
fn every_symbol_at_once_arrives_each_second() {
    let broker = start();
    broker.log_in("someone", "1");
    broker.login_state();
    let symbols = (1..=2_000).map(|n| sample(&format!("S{n:04}"))).collect();
    broker.say(HostMessageV1::StartPrices { symbols });
    let began = Instant::now();
    for _ in 0..3 {
        assert_eq!(broker.prices().len(), 2_000);
    }
    assert!(began.elapsed() < Duration::from_secs(8));
    assert_eq!(broker.stop(), BrokerEnd::ByItself);
}

#[test]
fn the_list_has_every_symbol_and_a_code_counts_more_than_a_name() {
    let running = start();
    assert!(running.broker.as_ref().unwrap().ready().gives_symbol_list);
    // No login is needed for it.
    running.say(HostMessageV1::ListSymbols {
        request_id: 3,
        kinds: vec![BrokerSymbolKindV1::Share, BrokerSymbolKindV1::Index],
    });
    let mut all = Vec::new();
    loop {
        match running.hear() {
            BrokerMessageV1::SymbolList {
                request_id: 3,
                symbols,
                more,
            } => {
                all.extend(symbols);
                if !more {
                    break;
                }
            }
            other => panic!("{other:?}"),
        }
    }
    assert_eq!(all.len(), 2_001);
    let mut linked = sample("ANOTHER-NAME");
    linked.code = Some(all[7].code.clone());
    let mut gone = sample("S0007");
    gone.code = Some("9999".to_string());
    running.say(HostMessageV1::FindSymbols {
        request_id: 4,
        symbols: vec![linked, gone],
    });
    let BrokerMessageV1::Symbols { symbols, .. } = running.hear() else {
        panic!("no answer");
    };
    assert_eq!(symbols[0].name.as_deref(), Some("Sample share 7"));
    assert!(!symbols[1].known);
}
