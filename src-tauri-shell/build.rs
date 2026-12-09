fn main() {
    println!("cargo:rerun-if-changed=../dist");
    println!("cargo:rerun-if-changed=gen/build-info.json");
    tauri_build::build();

    // tauri-build only links the compiled Windows resources (including the
    // comctl32 v6 application manifest) into `[[bin]]` targets. A lib test
    // harness would otherwise load the system comctl32 (v5.82), which exports
    // no `TaskDialogIndirect`, and die at load with
    // STATUS_ENTRYPOINT_NOT_FOUND (0xC0000139). Re-emitting the resource
    // object conflicts with the one binary targets already link (LNK1123),
    // so add the manifest dependency through the linker instead.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!(
            "cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
        );
    }
}
