// swift-tools-version: 6.0

import PackageDescription
import Foundation

// Check if we should use local build (for development) or binary target (for production)
let useLocalBuild = ProcessInfo.processInfo.environment["BBSWIFT_USE_LOCAL_BUILD"] != nil

let package = Package(
    name: "BBSwift",
    platforms: [
        .macOS(.v15), 
        .iOS(.v18)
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
                .linkedLibrary("bbswift"),
                .linkedLibrary("c++"),
                .unsafeFlags(["-L", "/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/bb-swift/lib"])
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
