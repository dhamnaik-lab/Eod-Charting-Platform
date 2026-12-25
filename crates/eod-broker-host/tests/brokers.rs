//! Good and bad brokers, installed and run as the app does it.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use eod_broker_host::{
    BrokerEnd, BrokerEvent, BrokerPackage, BrokerProcess, BrokerStore, BrokerTimes,
};
use eod_plugin_sdk::broker::{BrokerMessageV1, HostMessageV1};
use tempfile::TempDir;

const TIMES: BrokerTimes = BrokerTimes {
    ready: Duration::from_secs(10),
    stop: Duration::from_secs(3),
};

/// The program of `examples/bad_broker.rs`. Cargo builds it for the tests.
fn bad_program() -> PathBuf {
    let tests = std::env::current_exe().unwrap();
    let name = format!("bad_broker{}", std::env::consts::EXE_SUFFIX);
    let program = tests
        .ancestors()
        .nth(2)
        .unwrap()
        .join("examples")
        .join(name);
    assert!(program.is_file(), "{} is missing", program.display());
    program
}

fn write_plugin(folder: &Path, mode: &str) {
    fs::create_dir_all(folder.join("more")).unwrap();
    fs::copy(bad_program(), folder.join("bad.exe")).unwrap();
    fs::write(folder.join("mode.txt"), mode).unwrap();
    fs::write(folder.join("more").join("help.txt"), "help").unwrap();
    fs::write(
        folder.join("broker.json"),
        r#"{"id":"bad","name":"Bad broker","version":"1.0","publisher":"Tests","contractVersion":1,
            "program":{"windows":"bad.exe","linux":"bad.exe","macos":"bad.exe"},"offers":["livePrices"]}"#,
    )
    .unwrap();
}

struct Setup {
    // The folders are deleted at the end of the test.
    _folder: TempDir,
    source: PathBuf,
    root: PathBuf,
    store: BrokerStore,
}

fn installed(mode: &str) -> Setup {
    let folder = TempDir::new().unwrap();
    let source = folder.path().join("picked");
    let root = folder.path().join("brokers");
    write_plugin(&source, mode);
    let store = BrokerStore::new(&root);
    store
        .install(&BrokerPackage::read(&source).unwrap())
        .unwrap();
    Setup {
        _folder: folder,
        source,
        root,
        store,
    }
}

fn switched_on(mode: &str) -> Setup {
    let setup = installed(mode);
    setup.store.set_on(true).unwrap();
    setup.store.set_enabled("bad", true).unwrap();
    setup
}

fn start(setup: &Setup, times: BrokerTimes) -> Result<BrokerProcess, String> {
    BrokerProcess::start(&setup.store.open("bad").unwrap(), times)
}

fn start_error(mode: &str, times: BrokerTimes) -> String {
    match start(&switched_on(mode), times) {
        Ok(_) => panic!("{mode} was started"),
        Err(problem) => problem,
    }
}

#[test]
fn everything_starts_switched_off() {
    let folder = TempDir::new().unwrap();
    let nothing = BrokerStore::new(folder.path().join("never made"));
    let list = nothing.list().unwrap();
    assert!(!list.on && list.brokers.is_empty());
    assert!(!folder.path().join("never made").exists());

    let setup = installed("");
    let list = setup.store.list().unwrap();
    assert!(!list.on);
    assert!(!list.brokers[0].enabled && list.brokers[0].problem.is_none());
    assert!(setup.store.open("bad").unwrap_err().contains("Brokers are"));
    setup.store.set_on(true).unwrap();
    assert!(setup.store.open("bad").unwrap_err().contains("This broker"));
    setup.store.set_enabled("bad", true).unwrap();
    assert!(setup.store.open("bad").is_ok());
    setup.store.set_on(false).unwrap();
    assert!(setup.store.open("bad").is_err());
    // The broker keeps its own switch while the section is off.
    assert!(setup.store.list().unwrap().brokers[0].enabled);
}

#[test]
fn a_changed_added_or_missing_file_switches_the_broker_off() {
    type Change = fn(&Path);
    let changes: [Change; 4] = [
        |folder| fs::write(folder.join("mode.txt"), "crash").unwrap(),
        |folder| fs::write(folder.join("extra.dll"), "x").unwrap(),
        |folder| fs::remove_file(folder.join("more").join("help.txt")).unwrap(),
        |folder| {
            fs::rename(folder.join("mode.txt"), folder.join("Mode2.txt")).unwrap();
        },
    ];
    for change in changes {
        let setup = switched_on("");
        change(&setup.root.join("installed").join("bad"));
        let list = setup.store.list().unwrap();
        assert!(!list.brokers[0].enabled);
        assert!(list.brokers[0]
            .problem
            .as_ref()
            .unwrap()
            .contains("changed"));
        assert!(setup.store.open("bad").unwrap_err().contains("changed"));
        assert!(setup.store.set_enabled("bad", true).is_err());
        // Adding it again approves it again, switched off.
        let again = BrokerPackage::read(&setup.source).unwrap();
        assert!(!setup.store.install(&again).unwrap().enabled);
        setup.store.set_enabled("bad", true).unwrap();
        assert!(setup.store.open("bad").is_ok());
    }
}

#[test]
fn files_that_change_after_they_were_shown_are_not_installed() {
    let setup = switched_on("");
    let shown = BrokerPackage::read(&setup.source).unwrap();
    fs::write(setup.source.join("mode.txt"), "crash").unwrap();
    let problem = setup.store.install(&shown).unwrap_err();
    assert!(problem.contains("Nothing was installed"), "{problem}");
    // The one from before is still there and still approved.
    assert!(setup.store.open("bad").is_ok());
}

#[test]
fn a_folder_that_is_no_plugin_is_refused() {
    let folder = TempDir::new().unwrap();
    let read = |path: &Path| BrokerPackage::read(path).unwrap_err();
    assert!(read(folder.path()).contains("no broker.json"));
    assert!(read(&folder.path().join("none")).contains("could not be read"));
    let source = folder.path().join("picked");
    write_plugin(&source, "");
    assert!(read(&source.join("mode.txt")).contains("own folder"));
    fs::remove_file(source.join("bad.exe")).unwrap();
    assert!(read(&source).contains("is not in the folder"));
}

#[cfg(unix)]
#[test]
fn a_link_in_the_folder_is_refused() {
    let folder = TempDir::new().unwrap();
    write_plugin(folder.path(), "");
    std::os::unix::fs::symlink("/bin/sh", folder.path().join("more/sh")).unwrap();
    let problem = BrokerPackage::read(folder.path()).unwrap_err();
    assert!(problem.contains("contains a link"), "{problem}");
}

#[cfg(windows)]
#[test]
fn a_link_in_the_folder_is_refused() {
    let folder = TempDir::new().unwrap();
    let source = folder.path().join("picked");
    write_plugin(&source, "");
    // A junction, because a real symbolic link needs special rights.
    let made = std::process::Command::new("cmd")
        .args(["/c", "mklink", "/J"])
        .arg(source.join("elsewhere"))
        .arg(folder.path())
        .output()
        .unwrap();
    assert!(made.status.success());
    let problem = BrokerPackage::read(&source).unwrap_err();
    assert!(problem.contains("contains a link"), "{problem}");
}

#[test]
fn a_damaged_list_uses_no_broker_and_says_which_file() {
    let setup = switched_on("");
    for text in [
        "{",
        r#"{"version":2,"on":true,"brokers":{}}"#,
        r#"{"version":1,"on":true,"brokers":{"../x":{"fingerprint":"","enabled":true}}}"#,
    ] {
        fs::write(setup.root.join("brokers.json"), text).unwrap();
        let problem = setup.store.list().unwrap_err();
        assert!(problem.contains("brokers.json"), "{problem}");
        assert!(setup.store.open("bad").is_err());
    }
}

#[test]
fn a_program_is_started_and_ends_when_it_is_told_to() {
    let setup = switched_on("");
    let broker = start(&setup, TIMES).unwrap();
    assert_eq!(broker.ready().max_symbols, 10);
    // It runs in a folder of its own, not among its installed files.
    let event = broker.next_event(Duration::from_secs(10));
    assert!(
        matches!(&event, Some(BrokerEvent::Message(BrokerMessageV1::Log { message, .. })) if message == "bad"),
        "{event:?}"
    );
    assert_eq!(broker.next_event(Duration::from_millis(50)), None);
    assert_eq!(broker.stop(), BrokerEnd::ByItself);
    assert!(setup
        .root
        .join("data")
        .join("bad")
        .join("own.txt")
        .is_file());
    // What it wrote there did not change its fingerprint.
    assert!(setup.store.open("bad").is_ok());
}

#[test]
fn a_running_broker_is_not_replaced_removed_or_started_twice() {
    let setup = switched_on("");
    let broker = start(&setup, TIMES).unwrap();
    broker.next_event(Duration::from_secs(10));
    let again = BrokerPackage::read(&setup.source).unwrap();
    for problem in [
        setup.store.remove("bad").unwrap_err(),
        setup.store.install(&again).unwrap_err(),
    ] {
        assert!(problem.contains("Stop it first"), "{problem}");
    }
    let second = start(&setup, TIMES).err().unwrap();
    assert!(second.contains("running already"), "{second}");
    assert!(setup.store.open("bad").is_ok(), "nothing has changed");
    broker.stop();
    setup.store.remove("bad").unwrap();
    assert!(setup.store.list().unwrap().brokers.is_empty());
    assert!(!setup.root.join("installed").join("bad").exists());
    assert!(!setup.root.join("data").join("bad").exists());
    assert!(setup.store.remove("bad").is_err());
    assert!(setup.store.remove("..").is_err());
}

#[test]
fn a_silent_an_old_and_a_crashing_program_are_told_with_a_reason() {
    let short = BrokerTimes {
        ready: Duration::from_millis(700),
        ..TIMES
    };
    let began = Instant::now();
    assert!(start_error("silent", short).contains("did not answer"));
    assert!(began.elapsed() < Duration::from_secs(5));
    assert!(start_error("crash", TIMES).contains("has ended"));
    assert!(start_error("old", TIMES).contains("contract version 9"));
    assert!(start_error("endless line", TIMES).contains("too long"));
}

#[test]
fn a_program_that_sends_rubbish_is_not_listened_to_any_more() {
    let broker = start(&switched_on("rubbish"), TIMES).unwrap();
    let mut faults = 0;
    let end = loop {
        match broker.next_event(Duration::from_secs(10)).unwrap() {
            BrokerEvent::Fault(problem) => {
                // The line itself is never repeated.
                assert!(!problem.contains("4711"), "{problem}");
                faults += 1;
            }
            BrokerEvent::Ended(reason) => break reason,
            other => panic!("{other:?}"),
        }
    };
    // One wrong line came before the first answer.
    assert_eq!(faults, 19);
    assert!(end.contains("wrong lines"), "{end}");
}

#[test]
fn a_program_that_sends_too_much_waits_and_loses_nothing() {
    let broker = start(&switched_on("flood"), TIMES).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    for expected in 1..=5_000 {
        match broker.next_event(Duration::from_secs(10)).unwrap() {
            BrokerEvent::Message(BrokerMessageV1::Prices { prices }) => {
                assert_eq!(prices[0].time_us, expected);
            }
            other => panic!("{other:?}"),
        }
    }
    // It does not look at its input, so it has to be ended.
    let quick = Instant::now();
    drop(broker);
    assert!(quick.elapsed() < Duration::from_secs(5));
}

#[test]
fn a_program_that_does_not_stop_or_read_is_ended() {
    let setup = switched_on("stubborn");
    let broker = start(
        &setup,
        BrokerTimes {
            stop: Duration::from_millis(200),
            ..TIMES
        },
    )
    .unwrap();
    // It never reads, so at some time a message cannot be handed over. The
    // app gets an error and does not hang.
    let refused = (0..200).any(|_| {
        let long = "x".repeat(4_000);
        let symbols = vec![eod_plugin_sdk::broker::BrokerSymbolV1 {
            exchange: "X".to_string(),
            symbol: long,
        }];
        broker
            .send(&HostMessageV1::StartPrices { symbols })
            .is_err()
    });
    assert!(refused);
    assert_eq!(broker.stop(), BrokerEnd::Forced);
    // Nothing holds its files any more.
    setup.store.remove("bad").unwrap();
}

/// Not a test of its own: the app that `a_killed_app_takes_the_program_with_it`
/// kills.
#[test]
#[ignore = "run by another test"]
fn app_to_be_killed() {
    let root = PathBuf::from(std::env::var_os("EOD_TEST_BROKER_ROOT").unwrap());
    let store = BrokerStore::new(&root);
    let _broker = BrokerProcess::start(&store.open("bad").unwrap(), TIMES).unwrap();
    fs::write(root.join("started"), "").unwrap();
    std::thread::sleep(Duration::from_secs(60));
}

/// On Windows even a program that does not look at its input ends.
#[cfg(windows)]
#[test]
fn a_killed_app_takes_the_program_with_it() {
    let setup = switched_on("stubborn");
    let mut app = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "app_to_be_killed", "--ignored"])
        .env("EOD_TEST_BROKER_ROOT", &setup.root)
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let until = Instant::now() + Duration::from_secs(20);
    while !setup.root.join("started").exists() {
        assert!(Instant::now() < until, "the broker was not started");
        std::thread::sleep(Duration::from_millis(20));
    }
    let program = setup.root.join("installed").join("bad").join("bad.exe");
    assert!(fs::remove_file(&program).is_err(), "it runs");
    app.kill().unwrap();
    app.wait().unwrap();
    let until = Instant::now() + Duration::from_secs(5);
    while fs::remove_file(&program).is_err() {
        assert!(Instant::now() < until, "the program still runs");
        std::thread::sleep(Duration::from_millis(20));
    }
}
