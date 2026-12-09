use std::{env, fs, path::PathBuf};

fn main() {
    // Bundle every capability manifest, never executables or a fixed capability list.
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let apps = root.join("../..");
    let target = root.join("mcp-capabilities");
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=capability-inputs.json");
    println!("cargo:rerun-if-changed=../../../skills");
    fs::create_dir_all(&target).expect("Cannot create bundled capability directory");
    // Filled by scripts/prepare-bun.ts; must exist for the resource mapping even when it is empty.
    fs::create_dir_all(root.join("bundled-apps")).expect("Cannot create bundled apps directory");
    for entry in fs::read_dir(&target).expect("Cannot list bundled capabilities") {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|ext| ext == "json") {
            fs::remove_file(path).expect("Cannot remove stale bundled capability");
        }
    }
    for entry in fs::read_dir(&apps).expect("Cannot discover capability projects") {
        let entry = entry.unwrap();
        let mut manifest = entry.path().join("vulcanus-capability.json");
        if !manifest.is_file() {
            manifest = entry.path().join("vulcanus-mcp.json");
        }
        if manifest.is_file() {
            println!("cargo:rerun-if-changed={}", manifest.display());
            fs::copy(
                &manifest,
                target.join(entry.file_name()).with_extension("json"),
            )
            .expect("Cannot bundle capability manifest");
        }
    }
    tauri_build::build()
}
