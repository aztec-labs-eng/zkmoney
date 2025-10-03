use std::path::PathBuf;
use std::fs;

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
    
    // Add header guards to generated SwiftBridgeCore.h
    add_header_guards_to_file("../Swift/Sources/BBSwift/SwiftBridgeCore.h");
    
    // Also update the BBSwiftLib copy if it exists
    add_header_guards_to_file("../Swift/Sources/BBSwiftLib/include/SwiftBridgeCore.h");
}

fn add_header_guards_to_file(path: &str) {
    let path_buf = PathBuf::from(path);
    if !path_buf.exists() {
        return;
    }
    
    let content = match fs::read_to_string(&path_buf) {
        Ok(c) => c,
        Err(_) => return,
    };
    
    // Check if header guards already exist
    if content.contains("#ifndef SWIFT_BRIDGE_CORE_H") {
        println!("cargo:warning=   ✅ Header guards already exist in {}", path);
        return;
    }
    
    // Add header guards
    let new_content = format!(
        "#ifndef SWIFT_BRIDGE_CORE_H\n#define SWIFT_BRIDGE_CORE_H\n\n{}\n#endif // SWIFT_BRIDGE_CORE_H\n",
        content.trim()
    );
    
    if let Err(e) = fs::write(&path_buf, new_content) {
        println!("cargo:warning=   ⚠️  Failed to add header guards to {}: {}", path, e);
    } else {
        println!("cargo:warning=   ✅ Added header guards to {}", path);
    }
}
