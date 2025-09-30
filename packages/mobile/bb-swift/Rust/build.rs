use std::path::PathBuf;

fn main() {
    // List all Rust files containing #[swift_bridge::bridge] modules
    let bridges = vec!["src/lib.rs"];
    
    // Tell Cargo to rerun this build script if lib.rs changes
    for path in &bridges {
        println!("cargo:rerun-if-changed={}", path);
    }
    
    // Parse the bridge modules and generate Swift bindings
    // The output directory for generated Swift files
    let out_dir = PathBuf::from("../Swift/Sources/BBSwift");
    
    swift_bridge_build::parse_bridges(bridges)
        .write_all_concatenated(out_dir, env!("CARGO_PKG_NAME"));
    
    println!("cargo:warning=✅ Swift bridge files generated in Swift/Sources/BBSwift/");
}
