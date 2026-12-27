//! Questions at the terminal, and a page in the browser.

use std::io::{stdin, stdout, Write};
use std::process::{Command, Stdio};

/// Asks for one line. `None` at the end of the input.
pub fn ask(label: &str, secret: bool) -> Option<String> {
    let note = if secret { " (not shown)" } else { "" };
    print!("       {label}{note}: ");
    let _ = stdout().flush();
    let hidden = secret.then(Hidden::new);
    let mut line = String::new();
    let read = stdin().read_line(&mut line);
    if hidden.is_some() {
        println!();
    }
    match read {
        Ok(count) if count > 0 => Some(line.trim_end_matches(['\r', '\n']).to_string()),
        _ => None,
    }
}

/// Opens an address in the browser. It is never printed: it can hold a key.
pub fn open_page(address: &str) -> Result<(), String> {
    #[cfg(windows)]
    let mut command = {
        // Not `cmd /c start`, which would read `&` in the address as a command.
        let mut command = Command::new("rundll32.exe");
        command.arg("url.dll,FileProtocolHandler");
        command
    };
    #[cfg(target_os = "macos")]
    let mut command = Command::new("open");
    #[cfg(not(any(windows, target_os = "macos")))]
    let mut command = Command::new("xdg-open");
    command
        .arg(address)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(drop)
        .map_err(|error| format!("The browser could not be opened: {error}"))
}

/// While it exists, the terminal does not show what is typed.
#[cfg(windows)]
struct Hidden(Option<windows::Win32::System::Console::CONSOLE_MODE>);

#[cfg(windows)]
impl Hidden {
    fn new() -> Self {
        use windows::Win32::System::Console::{
            GetConsoleMode, GetStdHandle, SetConsoleMode, CONSOLE_MODE, ENABLE_ECHO_INPUT,
            STD_INPUT_HANDLE,
        };
        let mut mode = CONSOLE_MODE::default();
        // SAFETY: the handle belongs to the process and is not closed here;
        // `mode` lives through the call. Without a console both calls fail.
        let hidden = unsafe {
            GetStdHandle(STD_INPUT_HANDLE).is_ok_and(|input| {
                GetConsoleMode(input, &mut mode).is_ok()
                    && SetConsoleMode(input, mode & !ENABLE_ECHO_INPUT).is_ok()
            })
        };
        Self(hidden.then_some(mode))
    }
}

#[cfg(windows)]
impl Drop for Hidden {
    fn drop(&mut self) {
        use windows::Win32::System::Console::{GetStdHandle, SetConsoleMode, STD_INPUT_HANDLE};
        if let Some(mode) = self.0 {
            // SAFETY: as in `new`. The mode is the one that was there before.
            unsafe {
                if let Ok(input) = GetStdHandle(STD_INPUT_HANDLE) {
                    let _ = SetConsoleMode(input, mode);
                }
            }
        }
    }
}

#[cfg(not(windows))]
struct Hidden;

#[cfg(not(windows))]
impl Hidden {
    fn new() -> Self {
        let _ = Command::new("stty").arg("-echo").status();
        Self
    }
}

#[cfg(not(windows))]
impl Drop for Hidden {
    fn drop(&mut self) {
        let _ = Command::new("stty").arg("echo").status();
    }
}
