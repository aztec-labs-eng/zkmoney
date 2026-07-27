fn main() {
    // libdeflate: required by libbb-external.a (barretenberg v4 uses libdeflate for gzip).
    // The upstream bb-external static archive doesn't include libdeflate objects,
    // so we pull them from the libdeflate-sys crate (which builds from vendored C source
    // via the `cc` crate, handling iOS cross-compilation automatically).
    //
    // DEP_LIBDEFLATE_ROOT is set by libdeflate-sys's build script (via `links = "libdeflate"`).
    let libdeflate_root = std::env::var("DEP_LIBDEFLATE_ROOT")
        .expect("DEP_LIBDEFLATE_ROOT not set — is libdeflate-sys in [dependencies]?");
    println!("cargo:rustc-link-search=native={}/lib", libdeflate_root);
    println!("cargo:rustc-link-lib=static=deflate");
}
