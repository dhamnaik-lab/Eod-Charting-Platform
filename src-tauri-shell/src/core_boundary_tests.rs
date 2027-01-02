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

/// Still to do: step 3 of `docs/changes/2027-01-01_IST_CORE_DECOUPLING.md`.
const KNOWN_LINKS: &[&str] = &["database/data_feed_host.rs"];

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
    let mut known = Vec::new();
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
                if KNOWN_LINKS.contains(&name.as_str()) {
                    known.push(name.clone());
                } else {
                    links.push(format!("{name}:{number}: {}", line.trim()));
                }
            }
        }
    }
    assert!(links.is_empty(), "new direct links:\n{}", links.join("\n"));
    for name in KNOWN_LINKS {
        assert!(
            known.iter().any(|found| found == name),
            "{name} has no direct link any more. Take it off KNOWN_LINKS."
        );
    }
}
