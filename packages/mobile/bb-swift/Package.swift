// swift-tools-version: 6.0

import PackageDescription
import Foundation

// Check if we should use local build (for development) or binary target (for production)
let useLocalBuild = ProcessInfo.processInfo.environment["BBSWIFT_USE_LOCAL_BUILD"] != nil

// Detect target architecture and build mode from environment variables
// Defaults to macOS debug build if not specified
let rustTarget = ProcessInfo.processInfo.environment["BBSWIFT_RUST_TARGET"] ?? "aarch64-apple-darwin"
let buildMode = ProcessInfo.processInfo.environment["BBSWIFT_BUILD_MODE"] ?? "debug"
let bbRsHash = ProcessInfo.processInfo.environment["BBSWIFT_BB_RS_HASH"] ?? "cef9780d3e58b1f1"

let package = Package(
    name: "BBSwift",
    platforms: [
        .macOS(.v15), 
        .iOS(.v15)
    ],
    products: [
        .library(
            name: "BBSwift",
            targets: ["BBSwift"]
        ),
        .executable(
            name: "bb-cli-tester",
            targets: ["CLITester"]
        ),
    ],
    targets: [
        .target(
            name: "BBSwift",
            dependencies: useLocalBuild ? ["BBSwiftLib"] : ["BBSwiftFramework"],
            path: "Swift/Sources/BBSwift"
        ),
        .executableTarget(
            name: "CLITester",
            dependencies: ["BBSwift"],
            path: "Swift/Tests/CLITester"
        ),
        .testTarget(
            name: "SwiftBridgeTest",
            dependencies: ["BBSwift"],
            path: "Swift/Tests/SwiftBridgeTest"
        ),
    ] + (useLocalBuild ? [
        // Local development targets (requires Rust compilation)
        .target(
            name: "BBSwiftLib",
            path: "Swift/Sources/BBSwiftLib",
            linkerSettings: [
                // Link the main Rust library (bbswift)
                .linkedLibrary("bbswift"),
                
                // Link ALL C++ barretenberg libraries (in correct order to resolve dependencies)
                // Note: bb-cli-lib is excluded as it contains a main() function that conflicts with the CLI tester
                .linkedLibrary("api"),
                .linkedLibrary("client_ivc"),
                .linkedLibrary("honk"),
                .linkedLibrary("ultra_honk"),
                .linkedLibrary("goblin"),
                .linkedLibrary("protogalaxy"),
                .linkedLibrary("eccvm"),
                .linkedLibrary("translator_vm"),
                .linkedLibrary("vm2"),
                .linkedLibrary("circuit_checker"),
                .linkedLibrary("relations"),
                .linkedLibrary("sumcheck"),
                .linkedLibrary("commitment_schemes"),
                .linkedLibrary("transcript"),
                .linkedLibrary("trace_to_polynomials"),
                .linkedLibrary("polynomials"),
                .linkedLibrary("ecc"),
                .linkedLibrary("numeric"),
                .linkedLibrary("srs"),
                .linkedLibrary("dsl"),
                .linkedLibrary("env"),
                
                // Crypto libraries
                .linkedLibrary("crypto_sha256"),
                .linkedLibrary("crypto_pedersen_hash"),
                .linkedLibrary("crypto_pedersen_commitment"),
                .linkedLibrary("crypto_blake2s"),
                .linkedLibrary("crypto_blake3s"),
                .linkedLibrary("crypto_keccak"),
                .linkedLibrary("crypto_poseidon2"),
                
                // Standard library components
                .linkedLibrary("stdlib_circuit_builders"),
                .linkedLibrary("stdlib_primitives"),
                .linkedLibrary("stdlib_schnorr"),
                .linkedLibrary("stdlib_aes128"),
                .linkedLibrary("stdlib_sha256"),
                .linkedLibrary("stdlib_blake2s"),
                .linkedLibrary("stdlib_blake3s"),
                .linkedLibrary("stdlib_keccak"),
                .linkedLibrary("stdlib_pedersen_hash"),
                .linkedLibrary("stdlib_pedersen_commitment"),
                .linkedLibrary("stdlib_poseidon2"),
                .linkedLibrary("stdlib_transcript"),
                .linkedLibrary("stdlib_honk_verifier"),
                .linkedLibrary("stdlib_eccvm_verifier"),
                .linkedLibrary("stdlib_goblin_verifier"),
                .linkedLibrary("stdlib_merge_verifier"),
                .linkedLibrary("stdlib_translator_vm_verifier"),
                .linkedLibrary("stdlib_protogalaxy_verifier"),
                
                // External libraries
                .linkedLibrary("ext_starknet_crypto_poseidon"),
                
                // Base library
                .linkedLibrary("common"),
                .linkedLibrary("barretenberg"),
                
                // Link libdeflate (compression library)
                .linkedLibrary("deflate"),
                
                // Link C++ standard library
                .linkedLibrary("c++"),
                
                // Add library search paths (dynamically based on target and build mode)
                .unsafeFlags([
                    // Rust library location
                    "-L", "\(#filePath.replacingOccurrences(of: "/Package.swift", with: ""))/Rust/target/\(rustTarget)/\(buildMode)",
                    
                    // C++ libraries location (bb_rs hash is dynamically detected)
                    "-L", "\(#filePath.replacingOccurrences(of: "/Package.swift", with: ""))/Rust/target/\(rustTarget)/\(buildMode)/build/bb_rs-\(bbRsHash)/out/build/lib",
                    "-L", "\(#filePath.replacingOccurrences(of: "/Package.swift", with: ""))/Rust/target/\(rustTarget)/\(buildMode)/build/bb_rs-\(bbRsHash)/out/build/_deps/libdeflate-build"
                ])
                // Note: stubs.c provides implementations for ACIR functions that bb_rs references but bb-swift doesn't use
            ]
        ),
    ] : [
        // Production binary target (pre-built XCFramework)
        .binaryTarget(
            name: "BBSwiftFramework",
            url: "https://github.com/zkpassport/aztec-packages/releases/download/aztec-packages-v0.46.1/BBSwift.xcframework.zip",
            checksum: "placeholder_checksum_will_be_updated_when_framework_is_published"
        ),
    ])
)
