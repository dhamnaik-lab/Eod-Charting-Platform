//! The plugin with a simulated Upstox on this PC, only for the tests.

use std::process::ExitCode;

fn main() -> ExitCode {
    let port = std::env::var("UPSTOX_SIMULATED").expect("a port, such as 4711");
    let web = format!("http://127.0.0.1:{port}");
    upstox::start(upstox::Addresses {
        live: format!("{web}/authorize"),
        live_scheme: "ws".to_string(),
        live_domain: "127.0.0.1".to_string(),
        history: format!("{web}/history/"),
        lists: ["NSE", "BSE"].map(|exchange| format!("{web}/list/{exchange}.json.gz")),
    })
}
