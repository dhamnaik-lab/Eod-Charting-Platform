//! Keeps the Core free of direct links to the code of one market.
//!
//! The Core reaches a market only through the plugin host: the SDK traits, and
//! `plugin_host::database_hooks` for work that still needs a SQLite connection.
//! A new link fails here. Add a hook for it instead of a name to the lists below.

use std::fs;
use std::path::{Path, PathBuf};

/// Code of the India plugins that has not moved into its own crate yet.
const PLUGIN_FILES: &[&str] = &[
    "bhavcopy/",
    "nifty_history",
    "india_plugins",
    "database/bse_",
    "database/corporate_action_",
    "database/duplicate_date_repair",
    "database/identity_evidence_resolver",
    "database/nse_identity_imports",
    "database/official_source_",
    "bin/eod-maintenance.rs",
];

/// Files that put the app together. They declare the modules and name the commands.
const COMPOSITION_FILES: &[&str] = &["lib.rs", "main.rs", "database.rs"];

const PLUGIN_MODULES: &[&str] = &[
    "bhavcopy::",
    "nifty_history::",
    "eod_plugin_india_",
    "bse_identity_imports::",
    "corporate_action_history::",
    "corporate_action_imports::",
    "duplicate_date_repair::",
    "identity_evidence_resolver::",
    "nse_identity_imports::",
    "official_source_candidate_review::",
    "official_source_candidate_validation::",
    "official_source_discovery::",
    "official_source_health::",
    "official_source_urls::",
    "official_source_version_history::",
];

fn rust_files(folder: &Path, found: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            rust_files(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            found.push(path);
        }
    }
}

fn is_test_file(name: &str) -> bool {
    name.split('/').any(|part| {
        let part = part.trim_end_matches(".rs");
        part == "tests" || part.ends_with("_tests") || part.ends_with("_test")
    })
}

/// The lines before the first inline test module, without comments.
fn shipped_lines(source: &str) -> Vec<(usize, &str)> {
    let lines: Vec<&str> = source.lines().collect();
    let end = (0..lines.len())
        .find(|&index| {
            lines[index].starts_with("#[cfg(")
                && lines[index].contains("test")
                && lines[index + 1..]
                    .iter()
                    .find(|line| !line.starts_with("#["))
                    .is_some_and(|line| line.contains("mod ") && line.ends_with('{'))
        })
        .unwrap_or(lines.len());
    lines[..end]
        .iter()
        .enumerate()
        .filter(|(_, line)| !line.trim_start().starts_with("//"))
        .map(|(index, line)| (index + 1, *line))
        .collect()
}

#[test]
fn core_has_no_direct_link_to_the_code_of_one_market() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    rust_files(&root, &mut files);
    assert!(files.len() > 100, "the source folder was not read");

    let mut links = Vec::new();
    for path in files {
        let name = path
            .strip_prefix(&root)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        if PLUGIN_FILES.iter().any(|prefix| name.starts_with(prefix))
            || COMPOSITION_FILES.contains(&name.as_str())
            || is_test_file(&name)
        {
            continue;
        }
        let source = fs::read_to_string(&path).unwrap();
        for (number, line) in shipped_lines(&source) {
            if PLUGIN_MODULES.iter().any(|module| line.contains(module)) {
                links.push(format!("{name}:{number}: {}", line.trim()));
            }
        }
    }
    assert!(links.is_empty(), "new direct links:\n{}", links.join("\n"));
}

/// The lines of a `Cargo.toml` that name `dependency`, each with its section.
fn dependency_lines(manifest: &Path, dependency: &str) -> Vec<(String, String)> {
    let source = fs::read_to_string(manifest).unwrap();
    let mut section = String::new();
    let mut found = Vec::new();
    for line in source.lines() {
        if line.starts_with('[') {
            section = line.trim().to_string();
        } else if line.starts_with(dependency) {
            found.push((section.clone(), line.trim().to_string()));
        }
    }
    found
}

/// The core crate has code that only tests may use, such as price-store locks that stay in
/// the folder of a test. A build that ships may not switch it on.
#[test]
fn the_core_crate_knows_no_plugin_and_its_test_code_stays_in_tests() {
    let app = Path::new(env!("CARGO_MANIFEST_DIR"));
    let crates = app.join("../crates");
    let core = crates.join("eod-core/Cargo.toml");
    assert!(dependency_lines(&core, "eod-plugin-india").is_empty());

    let mut users = 0;
    let mut manifests = vec![app.join("Cargo.toml")];
    for entry in fs::read_dir(&crates).unwrap() {
        manifests.push(entry.unwrap().path().join("Cargo.toml"));
    }
    for manifest in manifests.into_iter().filter(|path| path.is_file()) {
        for (section, line) in dependency_lines(&manifest, "eod-core") {
            users += 1;
            assert!(
                section == "[dev-dependencies]" || !line.contains("testing"),
                "{}: {section} {line}",
                manifest.display()
            );
        }
    }
    assert!(users >= 2, "the app no longer names the core crate");
}

/// The windows and their commands are in the app. The plugins ask for what they need of the
/// app through the feed kit.
#[test]
fn the_india_plugin_crates_know_no_window() {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).join("../crates");
    for name in ["eod-plugin-india-bhavcopy", "eod-plugin-india-ca"] {
        let manifest = crates.join(name).join("Cargo.toml");
        assert!(manifest.is_file(), "{}", manifest.display());
        for other in ["tauri", "eod-charting-platform-shell", "webview2"] {
            assert!(
                dependency_lines(&manifest, other).is_empty(),
                "{name} names {other}"
            );
        }
    }
}
