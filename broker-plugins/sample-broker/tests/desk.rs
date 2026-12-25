//! The sample broker on the page Settings > Brokers: added, approved,
//! switched, logged in to in each way, logged out of, forgotten and removed.

use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver};

use eod_broker_host::{BrokerDesk, BrokerLoginAnswer, BrokerLoginKept, BrokerLoginStep, DeskTimes};
use eod_plugin_sdk::broker::{BrokerSecretV1, BrokerValuesV1};
use tempfile::TempDir;

/// What is kept after a login: on Windows a file, elsewhere only memory.
const KEPT: BrokerLoginKept = if cfg!(windows) {
    BrokerLoginKept::Saved
} else {
    BrokerLoginKept::UntilClosed
};

struct Page {
    _folder: TempDir,
    picked: PathBuf,
    root: PathBuf,
    desk: BrokerDesk,
    /// The addresses the browser was opened with.
    opened: Receiver<String>,
}

fn new_desk(root: &Path) -> (BrokerDesk, Receiver<String>) {
    let (sender, opened) = channel();
    let desk = BrokerDesk::new(root, DeskTimes::default(), move |address| {
        sender.send(address.to_string()).is_ok()
    });
    (desk, opened)
}

/// Added and approved, and both switches on.
fn page() -> Page {
    let folder = TempDir::new().unwrap();
    let picked = folder.path().join("picked");
    let root = folder.path().join("brokers");
    fs::create_dir(&picked).unwrap();
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR")).join("broker.json");
    fs::copy(manifest, picked.join("broker.json")).unwrap();
    let program = Path::new(env!("CARGO_BIN_EXE_eod-broker-sample"));
    fs::copy(program, picked.join(program.file_name().unwrap())).unwrap();

    let (desk, opened) = new_desk(&root);
    let review = desk.review(&picked).unwrap();
    assert_eq!(review.manifest.id, "sample");
    assert!(review.replaces.is_none());
    desk.approve(&review.fingerprint).unwrap();
    desk.set_on(true).unwrap();
    desk.set_enabled("sample", true).unwrap();
    Page {
        _folder: folder,
        picked,
        root,
        desk,
        opened,
    }
}

fn typed(values: &[(&str, &str)]) -> BrokerValuesV1 {
    values
        .iter()
        .map(|(name, value)| ((*name).to_string(), BrokerSecretV1::new(*value)))
        .collect()
}

impl Page {
    fn kept(&self) -> BrokerLoginKept {
        self.desk.overview().unwrap().brokers[0].login
    }

    /// Opens the form and types a user name and a PIN.
    fn log_in(&self, user: &str, pin: &str) -> BrokerLoginAnswer {
        let form = self.desk.start_login("sample").unwrap();
        let BrokerLoginStep::Form {
            fields,
            help,
            problem: None,
        } = &form.step
        else {
            panic!("{form:?}")
        };
        assert_eq!(fields.len(), 2);
        assert!(!fields[0].secret && fields[1].secret && !help.is_empty());
        self.desk
            .answer_login(form.login, typed(&[("user", user), ("pin", pin)]))
            .unwrap()
    }
}

fn assert_done(answer: &BrokerLoginAnswer) {
    let done = BrokerLoginStep::Done {
        ends_at_us: None,
        kept: KEPT,
        problem: None,
    };
    assert_eq!(answer.step, done);
}

fn problem(answer: &BrokerLoginAnswer) -> &str {
    match &answer.step {
        BrokerLoginStep::Form {
            problem: Some(problem),
            ..
        } => problem,
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_wrong_pin_can_be_typed_again_and_a_login_is_kept() {
    let page = page();
    assert_eq!(page.kept(), BrokerLoginKept::Nothing);
    let refused = page.log_in("someone", "0000");
    // The sample broker repeats the PIN, and the app does not.
    assert_eq!(problem(&refused), "The sample broker refuses the PIN ***.");
    assert_eq!(page.kept(), BrokerLoginKept::Nothing);
    let values = typed(&[("user", "someone"), ("pin", "1234")]);
    assert_done(&page.desk.answer_login(refused.login, values).unwrap());
    assert_eq!(page.kept(), KEPT);
    // It is over, and the program has ended: the broker can be added again.
    assert!(page.desk.answer_login(refused.login, typed(&[])).is_err());
    let review = page.desk.review(&page.picked).unwrap();
    let replaces = review.replaces.unwrap();
    assert!(replaces.same_files && replaces.login == KEPT);
    page.desk.approve(&review.fingerprint).unwrap();
    assert!(!page.desk.overview().unwrap().brokers[0].broker.enabled);
    assert_eq!(page.kept(), KEPT);

    // The saved login is enough the next time.
    page.desk.set_enabled("sample", true).unwrap();
    assert_done(&page.desk.start_login("sample").unwrap());

    page.desk.forget_login("sample").unwrap();
    assert_eq!(page.kept(), BrokerLoginKept::Nothing);
    page.log_in("someone", "1234");
    page.desk.remove("sample").unwrap();
    assert!(page.desk.overview().unwrap().brokers.is_empty());
    assert!(page.desk.start_login("sample").is_err());
    let left = fs::read_dir(page.root.join("logins")).map_or(0, |files| files.count());
    assert_eq!(left, 0);
}

#[test]
fn a_one_time_password_is_asked_for() {
    let page = page();
    let asked = page.log_in("otp", "1234");
    let BrokerLoginStep::Question { fields } = &asked.step else {
        panic!("{asked:?}")
    };
    assert!(fields.len() == 1 && fields[0].secret);
    let wrong = page
        .desk
        .answer_login(asked.login, typed(&[("code", "999999")]))
        .unwrap();
    assert_eq!(problem(&wrong), "The one-time password is wrong.");
    let values = typed(&[("user", "otp"), ("pin", "1234")]);
    let asked = page.desk.answer_login(asked.login, values).unwrap();
    let right = typed(&[("code", "123456")]);
    assert_done(&page.desk.answer_login(asked.login, right).unwrap());
}

#[test]
fn the_browser_comes_back_with_the_login() {
    let page = page();
    let opened = page.log_in("browser", "1234");
    let BrokerLoginStep::Browser { host } = &opened.step else {
        panic!("{opened:?}")
    };
    let address = page.opened.recv().unwrap();
    let target = address
        .strip_prefix(&format!("http://{host}"))
        .unwrap()
        .to_string();
    let host = host.clone();
    let browser = std::thread::spawn(move || {
        let mut stream = TcpStream::connect(&host).unwrap();
        write!(stream, "GET {target} HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
        let mut page = String::new();
        stream.read_to_string(&mut page).unwrap();
        page
    });
    assert_done(&page.desk.wait_for_browser(opened.login).unwrap());
    assert!(browser.join().unwrap().contains("You can close this page"));
}

#[test]
fn a_log_out_ends_the_login_at_the_broker_too() {
    let page = page();
    assert!(page.desk.log_out("sample").is_err(), "no login yet");
    page.log_in("someone", "1234");
    let out = page.desk.log_out("sample").unwrap();
    assert!(out.was_logged_in && out.problem.is_none());
    assert_eq!(out.kept, BrokerLoginKept::Nothing);
    assert_eq!(page.kept(), BrokerLoginKept::Nothing);
}

/// On Windows the login is still there after a restart of the app, and a
/// damaged one is asked for again. Elsewhere it is gone with the app.
#[test]
fn a_login_after_a_restart_of_the_app() {
    let page = page();
    page.log_in("someone", "1234");
    let (restarted, _opened) = new_desk(&page.root);
    let first = restarted.start_login("sample").unwrap();
    if cfg!(windows) {
        assert_done(&first);
        fs::write(page.root.join("logins").join("sample.login"), "damaged").unwrap();
        let again = restarted.start_login("sample").unwrap();
        assert!(problem(&again).contains("cannot be read. Log in again."));
    } else {
        assert!(matches!(
            first.step,
            BrokerLoginStep::Form { problem: None, .. }
        ));
    }
}
