//! The plugin with a simulated Definedge on this PC, only for the tests.

use std::process::ExitCode;

fn main() -> ExitCode {
    let ports = std::env::var("DEFINEDGE_SIMULATED").expect("two ports, such as 4711,4712");
    let (web, live) = ports.split_once(',').expect("two ports");
    let web = format!("http://127.0.0.1:{web}");
    definedge::start(definedge::Addresses {
        sign_in: format!("{web}/sign-in/"),
        quotes: format!("{web}/quotes/"),
        history: format!("{web}/history/"),
        list: format!("{web}/allmaster.zip"),
        live: format!("ws://127.0.0.1:{live}/live/"),
    })
}
