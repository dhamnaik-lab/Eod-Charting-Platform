//! The plugin with the real addresses of Upstox. Nothing can change them from
//! outside, so the token goes nowhere else.

use std::process::ExitCode;

fn main() -> ExitCode {
    upstox::start(upstox::Addresses::real())
}
