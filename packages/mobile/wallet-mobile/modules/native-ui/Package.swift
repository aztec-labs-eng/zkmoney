// swift-tools-version:5.9
// NativeUIKit: the reusable SwiftUI design-system package for zk.money.
//
// This is an OVERLAY over the production sources in ios/ — the same files the
// NativeUI CocoaPod compiles into the app (its podspec globs ios/**/*.swift) and
// the PreviewApp folder-references. Nothing is moved or duplicated: SPM consumers
// (StorybookApp, tests, future packages) and the production app build the
// identical component implementations from one source of truth.
//
// Bridge/ (the Expo module layer) is excluded: it imports ExpoModulesCore and is
// production-app-only. Everything else — Theme, Shapes, Models, Components,
// Screens — is pure SwiftUI and compiles here unchanged. Resource access goes
// through NativeUIBundle, which resolves to Bundle.module under SWIFT_PACKAGE.
import PackageDescription

let package = Package(
    name: "NativeUIKit",
    platforms: [.iOS("15.1")],
    products: [
        .library(name: "NativeUIKit", targets: ["NativeUIKit"])
    ],
    dependencies: [
        // Same animation engine the production pod uses (lottie-ios ~> 4.5),
        // so SendFundsLink renders identically here (PreviewApp omits it and
        // relies on the #if canImport(Lottie) fallback).
        .package(url: "https://github.com/airbnb/lottie-ios.git", from: "4.5.0")
    ],
    targets: [
        .target(
            name: "NativeUIKit",
            dependencies: [
                .product(name: "Lottie", package: "lottie-ios")
            ],
            path: "ios",
            exclude: [
                "Bridge",
                "NativeUI.podspec",
                "Theme/EXEMPT_FONT_SITES.md",
            ],
            sources: [
                "Components",
                "Models",
                "Screens",
                "Shapes",
                "Theme",
            ],
            resources: [
                // .process flattens Fonts/ and Animations/ into the bundle root,
                // matching the pod's resource_bundles layout so NativeUIBundle
                // lookups behave identically in both packagings.
                .process("Assets.xcassets"),
                .process("Fonts"),
                .process("Animations"),
            ]
        ),
        .testTarget(
            name: "NativeUIKitTests",
            dependencies: ["NativeUIKit"],
            path: "Tests/NativeUIKitTests"
        ),
    ]
)
