//! A broker program that breaks the rules in a chosen way, for the tests.
//! The way is the content of `mode.txt` beside the program.

use std::io::{stdin, stdout, BufRead, Write};
use std::time::Duration;

const READY: &str = r#"{"type":"ready","contractVersion":1,"maxSymbols":10,"heartbeatMs":1000,"utcOffsetMinutes":0,"timePrecisionUs":1000000,"volume":"none"}"#;

fn say(line: &str) -> bool {
    let mut out = stdout().lock();
    writeln!(out, "{line}").and_then(|()| out.flush()).is_ok()
}

fn sleep_long() -> ! {
    loop {
        std::thread::sleep(Duration::from_secs(60));
    }
}

fn main() {
    let mode = std::env::current_exe()
        .ok()
        .and_then(|exe| std::fs::read_to_string(exe.with_file_name("mode.txt")).ok())
        .unwrap_or_default();
    let mode = mode.trim();
    match mode {
        "silent" => sleep_long(),
        "crash" => std::process::exit(3),
        "old" => {
            say(&READY.replace("\"contractVersion\":1", "\"contractVersion\":9"));
            sleep_long();
        }
        "endless line" => {
            let part = [b'x'; 65_536];
            while stdout().write_all(&part).is_ok() {}
            return;
        }
        _ => {}
    }
    say("something that is no message");
    say(r#"{"type":"news of a later version","text":"hello"}"#);
    say(READY);
    match mode {
        "rubbish" => {
            for _ in 0..100 {
                say("pin=4711 is no message");
            }
            sleep_long();
        }
        "flood" => {
            let mut time = 1;
            while say(&format!(
                r#"{{"type":"prices","prices":[{{"symbol":0,"timeUs":{time},"price":"1"}}]}}"#
            )) {
                time += 1;
            }
        }
        "stubborn" => sleep_long(),
        // Ends when it is told to, or when its input ends. Before that, it
        // says where it runs and leaves a file there.
        _ => {
            let folder = std::env::current_dir().unwrap();
            std::fs::write("own.txt", "kept").unwrap();
            say(&format!(
                r#"{{"type":"log","level":"info","message":{:?}}}"#,
                folder.file_name().unwrap().to_string_lossy()
            ));
            for line in stdin().lock().lines() {
                if line.is_ok_and(|line| line.contains("\"stop\"")) {
                    break;
                }
            }
        }
    }
}
