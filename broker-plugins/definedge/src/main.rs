//! The plugin with the real addresses of Definedge. Nothing can change them
//! from outside, so a login goes nowhere else.

use std::process::ExitCode;

fn main() -> ExitCode {
    definedge::start(definedge::Addresses::real())
}
