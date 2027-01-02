//! One-off historical corporate-action / identity maintenance runner.
//!
//! Built only with `--features maintenance-cli`; it is not part of the shipped desktop app.

use eod_charting_platform_shell::database::{
    self, try_run_controlled_identity_repair_maintenance,
    try_run_event_identity_resolution_maintenance,
    try_run_five_pair_consolidation_apply_maintenance, try_run_five_pair_consolidation_maintenance,
    try_run_historical_isin_bootstrap_maintenance,
};

fn main() {
    // The core asks the plugins about symbols and ISINs, so it has to know them.
    eod_charting_platform_shell::india_plugins::register_builtin_plugins();
    let args: Vec<_> = std::env::args_os().collect();

    let _maintenance_database_use = if args.iter().any(|arg| {
        arg.to_str()
            .is_some_and(|arg| arg.starts_with("--maintenance-corporate-action-"))
    }) {
        match database::database_use::acquire_use() {
            Ok(permit) => {
                for pair in args.windows(2).filter(|pair| pair[0] == "--database-file") {
                    let path = std::path::Path::new(&pair[1]);
                    let folder = path
                        .parent()
                        .filter(|p| !p.as_os_str().is_empty())
                        .unwrap_or_else(|| std::path::Path::new("."));
                    if let Err(error) = database::require_database_not_marked(folder) {
                        eprintln!("{error}");
                        std::process::exit(1);
                    }
                }
                Some(permit)
            }
            Err(error) => {
                eprintln!("{error}");
                std::process::exit(1);
            }
        }
    } else {
        None
    };

    match try_run_five_pair_consolidation_apply_maintenance(std::env::args()) {
        Ok(Some(exit_code)) => std::process::exit(exit_code),
        Ok(None) => {}
        Err(error) => {
            eprintln!("V1.14X five-pair live Apply maintenance failed: {error}");
            std::process::exit(1);
        }
    }

    match try_run_five_pair_consolidation_maintenance(std::env::args()) {
        Ok(Some(exit_code)) => std::process::exit(exit_code),
        Ok(None) => {}
        Err(error) => {
            eprintln!("V1.14W five-pair consolidation maintenance failed: {error}");
            std::process::exit(1);
        }
    }

    match try_run_event_identity_resolution_maintenance(std::env::args()) {
        Ok(Some(exit_code)) => std::process::exit(exit_code),
        Ok(None) => {}
        Err(error) => {
            eprintln!("V1.14E event identity resolution maintenance failed: {error}");
            std::process::exit(1);
        }
    }

    match try_run_controlled_identity_repair_maintenance(std::env::args()) {
        Ok(Some(exit_code)) => std::process::exit(exit_code),
        Ok(None) => {}
        Err(error) => {
            eprintln!("V1.13B-1 controlled identity repair maintenance failed: {error}");
            std::process::exit(1);
        }
    }

    match try_run_historical_isin_bootstrap_maintenance(std::env::args()) {
        Ok(Some(exit_code)) => std::process::exit(exit_code),
        Ok(None) => {}
        Err(error) => {
            eprintln!("V1.9.2 historical ISIN bootstrap maintenance failed: {error}");
            std::process::exit(1);
        }
    }

    eprintln!("eod-maintenance: no recognised maintenance flag supplied.");
    std::process::exit(2);
}
