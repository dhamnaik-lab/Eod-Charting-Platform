//! The desk with a broker that behaves badly. The good way, from adding to
//! removing, is tested with the sample broker.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use eod_broker_host::{
    BrokerDesk, BrokerLoginAnswer, BrokerLoginKept, BrokerLoginStep, BrokerTimes, DeskTimes,
};
use eod_plugin_sdk::broker::{BrokerOfferV1, BrokerSecretV1, BrokerValuesV1};
use tempfile::TempDir;

const TIMES: DeskTimes = DeskTimes {
    feed: eod_broker_host::FeedTimes::STANDARD,
    broker: BrokerTimes {
        ready: Duration::from_secs(10),
        stop: Duration::from_secs(3),
    },
    answer: Duration::from_secs(10),
    browser: Duration::from_secs(10),
};
const PIN: &str = "hidden-4711";

struct Setup {
    // The folders are deleted at the end of the test.
    _folder: TempDir,
    picked: PathBuf,
    root: PathBuf,
    desk: Arc<BrokerDesk>,
}

fn setup(mode: &str, times: DeskTimes) -> Setup {
    let folder = TempDir::new().unwrap();
    let picked = folder.path().join("picked");
    let root = folder.path().join("brokers");
    fs::create_dir(&picked).unwrap();
    fs::copy(env!("CARGO_BIN_EXE_bad_broker"), picked.join("bad.exe")).unwrap();
    fs::write(picked.join("mode.txt"), mode).unwrap();
    fs::write(
        picked.join("broker.json"),
        r#"{"id":"bad","name":"Bad broker","version":"1.0","publisher":"Tests","contractVersion":1,
            "program":{"windows":"bad.exe","linux":"bad.exe","macos":"bad.exe"},"offers":["livePrices","trading"]}"#,
    )
    .unwrap();
    let desk = BrokerDesk::new(&root, times, |_| panic!("no page may be opened"));
    Setup {
        _folder: folder,
        picked,
        root,
        desk: Arc::new(desk),
    }
}

fn switched_on(mode: &str, times: DeskTimes) -> Setup {
    let setup = setup(mode, times);
    let review = setup.desk.review(&setup.picked).unwrap();
    setup.desk.approve(&review.fingerprint).unwrap();
    setup.desk.set_on(true).unwrap();
    setup.desk.set_enabled("bad", true).unwrap();
    setup
}

fn pin() -> BrokerValuesV1 {
    BTreeMap::from([("pin".to_string(), BrokerSecretV1::new(PIN))])
}

/// Logs in with the PIN, after the form.
fn log_in(setup: &Setup) -> Result<BrokerLoginAnswer, String> {
    let form = setup.desk.start_login("bad").unwrap();
    assert!(matches!(
        form.step,
        BrokerLoginStep::Form { problem: None, .. }
    ));
    setup.desk.answer_login(form.login, pin())
}

/// Whether the broker's program has ended: nothing holds its files any more.
fn has_ended(setup: &Setup) -> bool {
    let review = setup.desk.review(&setup.picked).unwrap();
    setup.desk.approve(&review.fingerprint).is_ok()
}

fn all_files(folder: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for entry in fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            files.extend(all_files(&path));
        } else {
            files.push(path);
        }
    }
    files
}

#[test]
fn everything_is_off_at_first_and_nothing_is_made() {
    let setup = setup("", TIMES);
    let page = setup.desk.overview().unwrap();
    assert!(!page.on && page.brokers.is_empty());
    assert_eq!(page.saves_logins, cfg!(windows));
    let review = setup.desk.review(&setup.picked).unwrap();
    assert!(review.replaces.is_none());
    assert_eq!(review.files, 3);
    assert!(!setup.root.exists(), "looking at a folder installs nothing");

    setup.desk.approve(&review.fingerprint).unwrap();
    let page = setup.desk.overview().unwrap();
    assert!(!page.on && !page.brokers[0].broker.enabled);
    assert_eq!(page.brokers[0].login, BrokerLoginKept::Nothing);
    // No program is started while a switch is off.
    let off = |setup: &Setup| setup.desk.start_login("bad").unwrap_err();
    assert!(off(&setup).contains("switched off"));
    setup.desk.set_on(true).unwrap();
    assert!(off(&setup).contains("switched off"));
    assert!(!setup.root.join("data").exists());
}

/// For an app without switches: its approval is what allows a broker.
#[test]
fn an_approved_broker_can_be_allowed_and_others_cannot() {
    let setup = setup("", TIMES);
    assert!(setup.desk.allow("bad").unwrap_err().contains("installed"));
    assert_eq!(setup.desk.name_of("bad").unwrap(), None);
    let review = setup.desk.review(&setup.picked).unwrap();
    setup.desk.approve(&review.fingerprint).unwrap();
    setup.desk.allow("bad").unwrap();
    let page = setup.desk.overview().unwrap();
    assert!(page.on && page.brokers[0].broker.enabled);
    let name = setup.desk.name_of("bad").unwrap();
    assert_eq!(name, Some(review.manifest.name.clone()));
    let offers = |offer| setup.desk.check_offer("bad", offer);
    assert_eq!(offers(BrokerOfferV1::LivePrices), Ok(()));
    let history = offers(BrokerOfferV1::History).unwrap_err();
    assert_eq!(history, "Bad broker offers no history.");
    // A file that changed since the approval.
    let installed = setup.root.join("installed").join("bad");
    fs::write(installed.join("broker.json"), "{}").unwrap();
    assert!(setup.desk.allow("bad").is_err());
}

#[test]
fn only_the_folder_that_was_shown_is_installed() {
    let setup = setup("", TIMES);
    assert!(setup.desk.approve("").is_err());
    let review = setup.desk.review(&setup.picked).unwrap();
    assert!(setup.desk.approve("another one").is_err());
    // A wrong approval ends the question.
    assert!(setup.desk.approve(&review.fingerprint).is_err());
    assert!(setup.desk.overview().unwrap().brokers.is_empty());
}

#[test]
fn what_was_typed_is_in_no_answer_no_error_and_no_file() {
    let setup = switched_on("login: repeats the pin", TIMES);
    let answer = log_in(&setup).unwrap();
    let text = format!("{answer:?}{}", serde_json::to_string(&answer).unwrap());
    assert!(!text.contains("4711"), "{text}");
    let BrokerLoginStep::Form { problem, .. } = &answer.step else {
        panic!("{answer:?}")
    };
    assert_eq!(problem.as_deref(), Some("*** and *** are wrong"));
    // Nor on the command line: the program gets no argument.
    assert_eq!(answer.notes, ["started with 0 arguments, got ***"]);

    let page = setup.desk.overview().unwrap();
    // Without the fingerprint of the files: its digits can be the same by chance.
    let shown = serde_json::to_string(&page).unwrap();
    let shown = shown.replace(&page.brokers[0].broker.fingerprint, "");
    assert!(!shown.contains("4711"), "{shown}");
    let kept = if cfg!(windows) {
        BrokerLoginKept::Saved
    } else {
        BrokerLoginKept::UntilClosed
    };
    assert_eq!(page.brokers[0].login, kept);
    let files = all_files(&setup.root);
    assert_eq!(
        files
            .iter()
            .filter(|file| file.extension().is_some_and(|end| end == "login"))
            .count(),
        usize::from(cfg!(windows))
    );
    for file in files {
        let bytes = fs::read(&file).unwrap_or_default();
        let has_it = bytes.windows(PIN.len()).any(|part| part == PIN.as_bytes());
        assert!(!has_it, "{file:?}");
    }

    setup.desk.remove("bad").unwrap();
    assert!(setup.desk.overview().unwrap().brokers.is_empty());
    assert!(!all_files(&setup.root)
        .iter()
        .any(|file| file.extension().is_some_and(|end| end == "login")));
}

#[test]
fn a_crash_during_a_login_is_told_without_the_pin() {
    let setup = switched_on("login: crash", TIMES);
    let problem = log_in(&setup).unwrap_err();
    assert!(problem.contains("has ended"), "{problem}");
    assert!(problem.contains("no luck with ***"), "{problem}");
    assert!(has_ended(&setup));
}

#[test]
fn a_program_that_does_not_answer_a_login_is_stopped() {
    let short = DeskTimes {
        answer: Duration::from_millis(400),
        ..TIMES
    };
    let setup = switched_on("login: silent", short);
    let problem = log_in(&setup).unwrap_err();
    assert!(problem.contains("did not answer"), "{problem}");
    assert!(has_ended(&setup));
}

#[test]
fn an_unsafe_login_page_is_not_opened() {
    for address in [
        "http://login.example.com/",
        "file:///C:/Windows/System32/calc.exe",
    ] {
        let setup = switched_on(&format!("login: opens {address}"), TIMES);
        let problem = log_in(&setup).unwrap_err();
        assert!(problem.contains("not safe"), "{problem}");
        assert!(has_ended(&setup));
    }
}

/// What ends a login while the broker has not answered.
#[test]
fn a_login_that_waits_ends_with_its_switch_the_section_and_the_app() {
    type End = fn(&BrokerDesk);
    let ends: [End; 5] = [
        |desk| desk.set_enabled("bad", false).unwrap(),
        |desk| desk.set_on(false).unwrap(),
        |desk| desk.end_login(None),
        |desk| desk.forget_login("bad").unwrap(),
        |desk| desk.remove("bad").unwrap(),
    ];
    for end in ends {
        let setup = switched_on("login: silent", TIMES);
        let form = setup.desk.start_login("bad").unwrap();
        // Another login's number ends nothing.
        setup.desk.end_login(Some(form.login + 1_000));
        let desk = Arc::clone(&setup.desk);
        let waits = std::thread::spawn(move || desk.answer_login(form.login, pin()));
        std::thread::sleep(Duration::from_millis(200));
        assert!(!waits.is_finished());
        let began = Instant::now();
        end(&setup.desk);
        assert!(began.elapsed() < Duration::from_secs(5));
        assert!(waits.join().unwrap().unwrap_err().contains("stopped"));
        assert!(setup.desk.answer_login(form.login, pin()).is_err());
        assert!(has_ended(&setup));
    }
}

#[test]
fn a_program_that_is_silent_from_the_start_can_be_given_up() {
    let setup = switched_on("silent", TIMES);
    let desk = Arc::clone(&setup.desk);
    let began = Instant::now();
    let starts = std::thread::spawn(move || desk.start_login("bad"));
    std::thread::sleep(Duration::from_millis(300));
    setup.desk.end_login(None);
    assert!(starts.join().unwrap().is_err());
    assert!(began.elapsed() < Duration::from_secs(8), "not after 10");
    assert!(has_ended(&setup));
}

#[test]
fn a_new_login_ends_the_one_before() {
    let setup = switched_on("login: silent", TIMES);
    let first = setup.desk.start_login("bad").unwrap();
    let second = setup.desk.start_login("bad").unwrap();
    assert!(setup
        .desk
        .answer_login(first.login, pin())
        .unwrap_err()
        .contains("is over"));
    setup.desk.end_login(Some(second.login));
    assert!(has_ended(&setup));
}

#[test]
fn a_name_that_is_no_broker_touches_no_file() {
    let setup = switched_on("", TIMES);
    for id in ["..", "../bad", "none", ""] {
        assert!(setup.desk.remove(id).is_err(), "{id}");
        assert!(setup.desk.set_enabled(id, true).is_err());
        assert!(setup.desk.start_login(id).is_err());
        assert!(setup.desk.log_out(id).is_err());
    }
    assert!(setup.desk.forget_login("../bad").is_err());
    assert!(setup.desk.overview().unwrap().brokers[0].broker.enabled);
}
