//! One running broker program.
//!
//! Three threads besides the caller: one reads the program's lines, one
//! writes to it, and the caller takes the events. Between the reader and the
//! caller is a queue of fixed size. When it is full, the reader waits, so the
//! program waits too; nothing is dropped and nothing piles up in memory.
//!
//! What the program sends is never written to a log here: it can hold parts
//! of a login.

use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender, TrySendError};
use std::thread;
use std::time::{Duration, Instant};

use eod_plugin_sdk::broker::{
    broker_line, BrokerManifestV1, BrokerMessageV1, BrokerReadyV1, HostMessageV1,
    BROKER_CONTRACT_VERSION, BROKER_MAX_LINE_BYTES,
};

use crate::files::{lock_file, patiently};
use crate::store::ApprovedBroker;

/// Events that may wait for the caller.
const WAITING_EVENTS: usize = 256;
/// Messages that may wait for the program to read them.
const WAITING_MESSAGES: usize = 64;
/// After this many wrong lines, the program is not listened to any more.
const MAX_FAULTS: usize = 20;
/// How soon the app notices that the user gave up.
pub(crate) const LOOK_AGAIN: Duration = Duration::from_millis(100);

/// How long the app waits for a program.
#[derive(Clone, Copy, Debug)]
pub struct BrokerTimes {
    /// For its first answer.
    pub ready: Duration,
    /// For its end after it was told to stop.
    pub stop: Duration,
}

impl Default for BrokerTimes {
    fn default() -> Self {
        Self {
            ready: Duration::from_secs(10),
            stop: Duration::from_secs(3),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum BrokerEvent {
    Message(BrokerMessageV1),
    /// A wrong line. The program goes on.
    Fault(String),
    /// The program ended or is not listened to any more. Nothing follows.
    Ended(String),
}

/// How a program ended when it was told to stop.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BrokerEnd {
    ByItself,
    /// It did not end in time and was ended.
    Forced,
}

/// A running broker. When it is dropped, the program is ended.
pub struct BrokerProcess {
    child: Child,
    ready: BrokerReadyV1,
    manifest: BrokerManifestV1,
    times: BrokerTimes,
    events: Option<Receiver<BrokerEvent>>,
    messages: Option<SyncSender<String>>,
    // On Windows the program and all it started end with it.
    _group: group::Group,
    // Last: while it is held, the broker is not replaced, removed or started
    // a second time.
    _lock: File,
}

impl BrokerProcess {
    /// Starts an approved broker and waits for its first answer.
    pub fn start(broker: &ApprovedBroker, times: BrokerTimes) -> Result<Self, String> {
        Self::start_unless(broker, times, &AtomicBool::new(false))
    }

    /// As [`Self::start`], and gives up soon after `given_up` is set.
    pub fn start_unless(
        broker: &ApprovedBroker,
        times: BrokerTimes,
        given_up: &AtomicBool,
    ) -> Result<Self, String> {
        let name = broker.manifest().name.clone();
        let lock = lock_file(&broker.lock)
            .map_err(|error| format!("{name} could not be started: {error}"))?
            .ok_or_else(|| format!("{name} is running already."))?;
        if given_up.load(Ordering::SeqCst) {
            return Err(format!("{name} was not started."));
        }
        let mut command = Command::new(broker.package.program());
        command
            // Not the installed folder: a file written there would change
            // the fingerprint.
            .current_dir(&broker.data_folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // Not read. It could hold a login.
            .stderr(Stdio::null());
        group::prepare(&mut command);
        let mut child = patiently(|| command.spawn())
            .map_err(|error| format!("{name} could not be started: {error}"))?;
        let group = match group::Group::around(&child) {
            Ok(group) => group,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{name} could not be started: {error}"));
            }
        };
        let (events, messages) = match (child.stdout.take(), child.stdin.take()) {
            (Some(output), Some(input)) => (listen(output), speak(input)),
            _ => unreachable!("both are piped"),
        };
        let mut process = Self {
            child,
            // Replaced by the program's own answer below.
            ready: BrokerReadyV1 {
                contract_version: BROKER_CONTRACT_VERSION,
                login_fields: Vec::new(),
                login_help: String::new(),
                max_symbols: 0,
                heartbeat_ms: 0,
                utc_offset_minutes: 0,
                time_precision_us: 0,
                volume: eod_plugin_sdk::broker::BrokerVolumeV1::None,
                gives_symbol_list: false,
                trading_hours: Vec::new(),
                history: Vec::new(),
                history_pause_ms: 0,
            },
            manifest: broker.manifest().clone(),
            times,
            events: Some(events),
            messages: Some(messages),
            _group: group,
            _lock: lock,
        };
        process.send(&HostMessageV1::Hello {
            contract_version: BROKER_CONTRACT_VERSION,
        })?;
        process.ready = process.first_answer(&name, given_up)?;
        Ok(process)
    }

    fn first_answer(&self, name: &str, given_up: &AtomicBool) -> Result<BrokerReadyV1, String> {
        let until = Instant::now() + self.times.ready;
        loop {
            if given_up.load(Ordering::SeqCst) {
                return Err(format!("{name} was stopped."));
            }
            let left = until.saturating_duration_since(Instant::now());
            match self.next_event(left.min(LOOK_AGAIN)) {
                Some(BrokerEvent::Message(BrokerMessageV1::Ready(ready))) => {
                    ready.check()?;
                    return Ok(ready);
                }
                // Nothing else means anything yet.
                None | Some(BrokerEvent::Message(_) | BrokerEvent::Fault(_)) if !left.is_zero() => {
                }
                Some(BrokerEvent::Ended(reason)) => {
                    return Err(format!("{name} could not be started. {reason}"))
                }
                _ => {
                    return Err(format!(
                        "{name} did not answer within {} seconds and was stopped.",
                        self.times.ready.as_secs_f32()
                    ))
                }
            }
        }
    }

    pub fn manifest(&self) -> &BrokerManifestV1 {
        &self.manifest
    }

    /// What the program stated about itself.
    pub fn ready(&self) -> &BrokerReadyV1 {
        &self.ready
    }

    /// Hands a message to the program. It never waits: a program that does
    /// not read its messages gives an error.
    pub fn send(&self, message: &HostMessageV1) -> Result<(), String> {
        let line = broker_line(message)?;
        let ended = || "The broker's program has ended.".to_string();
        match self.messages.as_ref().ok_or_else(ended)?.try_send(line) {
            Ok(()) => Ok(()),
            Err(TrySendError::Full(_)) => {
                Err("The broker's program does not read its messages.".to_string())
            }
            Err(TrySendError::Disconnected(_)) => Err(ended()),
        }
    }

    /// The next event, or `None` when none comes in time.
    pub fn next_event(&self, wait: Duration) -> Option<BrokerEvent> {
        let events = self.events.as_ref()?;
        match events.recv_timeout(wait) {
            Ok(event) => Some(event),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => Some(BrokerEvent::Ended(
                "The broker's program has ended.".to_string(),
            )),
        }
    }

    /// Tells the program to stop, and ends it when it does not.
    pub fn stop(mut self) -> BrokerEnd {
        let _ = self.send(&HostMessageV1::Stop);
        // Ends the program's input once the message is written. From here on,
        // what it still sends is read and thrown away, so it never waits.
        self.messages = None;
        self.events = None;
        let until = Instant::now() + self.times.stop;
        while Instant::now() < until {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return BrokerEnd::ByItself;
            }
            thread::sleep(Duration::from_millis(10));
        }
        self.end();
        BrokerEnd::Forced
    }

    fn end(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for BrokerProcess {
    fn drop(&mut self) {
        self.end();
    }
}

fn speak(mut input: ChildStdin) -> SyncSender<String> {
    let (sender, receiver) = sync_channel::<String>(WAITING_MESSAGES);
    thread::spawn(move || {
        for line in receiver {
            if input
                .write_all(line.as_bytes())
                .and_then(|()| input.flush())
                .is_err()
            {
                return;
            }
        }
    });
    sender
}

fn listen(output: ChildStdout) -> Receiver<BrokerEvent> {
    let (sender, receiver) = sync_channel(WAITING_EVENTS);
    thread::spawn(move || {
        let mut output = BufReader::with_capacity(64 * 1024, output);
        let end = read_lines(&mut output, &sender);
        let _ = sender.send(BrokerEvent::Ended(end));
        // Goes on until the program ends, so that it never waits for a reader.
        let _ = std::io::copy(&mut output, &mut std::io::sink());
    });
    receiver
}

/// Reads until the program ends, breaks the rules, or nobody listens. The
/// answer is the reason.
fn read_lines(output: &mut impl BufRead, events: &SyncSender<BrokerEvent>) -> String {
    let mut faults = 0;
    let mut line = Vec::new();
    loop {
        line.clear();
        let limit = BROKER_MAX_LINE_BYTES as u64 + 1;
        match output.by_ref().take(limit).read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => return "The broker's program has ended.".to_string(),
            Ok(_) if line.len() > BROKER_MAX_LINE_BYTES => {
                return "The broker's program sent a line that is too long, and is not used any more."
                    .to_string()
            }
            Ok(_) => {}
        }
        let read = std::str::from_utf8(&line)
            .map_err(|_| "The broker sent a line that is no text.".to_string())
            .map(str::trim);
        let event = match read {
            Ok("") | Ok("\u{feff}") => continue,
            Ok(text) => match BrokerMessageV1::from_line(text.trim_start_matches('\u{feff}')) {
                // A message of a later version is left out.
                Ok(BrokerMessageV1::Unknown) => continue,
                Ok(message) => BrokerEvent::Message(message),
                Err(problem) => BrokerEvent::Fault(problem),
            },
            Err(problem) => BrokerEvent::Fault(problem),
        };
        let fault = matches!(event, BrokerEvent::Fault(_));
        if events.send(event).is_err() {
            return String::new();
        }
        faults += usize::from(fault);
        if faults >= MAX_FAULTS {
            return format!(
                "The broker's program sent {MAX_FAULTS} wrong lines, and is not used any more."
            );
        }
    }
}

/// Ends the program together with the app, also when the app is killed.
#[cfg(windows)]
mod group {
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;
    use std::process::{Child, Command};

    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    pub(super) fn prepare(command: &mut Command) {
        command.creation_flags(CREATE_NO_WINDOW);
    }

    /// A Windows job object. Windows ends everything in it when its last
    /// handle closes, which also happens when the app is killed.
    pub(super) struct Group(HANDLE);

    // SAFETY: a job handle may be used and closed from any thread.
    unsafe impl Send for Group {}
    // SAFETY: nothing but closing it, which needs `&mut`, happens after `around`.
    unsafe impl Sync for Group {}

    impl Group {
        pub(super) fn around(child: &Child) -> Result<Self, String> {
            let text = |error: windows::core::Error| error.message();
            // SAFETY: no name and no security attributes are allowed. The
            // handle is owned by `Group` from here on.
            let group = Self(unsafe { CreateJobObjectW(None, None) }.map_err(text)?);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // SAFETY: the pointer and the size are those of `limits`, which
            // lives through the call.
            unsafe {
                SetInformationJobObject(
                    group.0,
                    JobObjectExtendedLimitInformation,
                    std::ptr::from_ref(&limits).cast(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            }
            .map_err(text)?;
            // SAFETY: `child` keeps its process handle open during the call.
            unsafe { AssignProcessToJobObject(group.0, HANDLE(child.as_raw_handle())) }
                .map_err(text)?;
            Ok(group)
        }
    }

    impl Drop for Group {
        fn drop(&mut self) {
            // SAFETY: the handle is open and closed only here.
            let _ = unsafe { CloseHandle(self.0) };
        }
    }
}

/// Elsewhere the program ends because its input ends, as the contract says.
#[cfg(not(windows))]
mod group {
    use std::process::{Child, Command};

    pub(super) fn prepare(_command: &mut Command) {}

    pub(super) struct Group;

    impl Group {
        pub(super) fn around(_child: &Child) -> Result<Self, String> {
            Ok(Self)
        }
    }
}
