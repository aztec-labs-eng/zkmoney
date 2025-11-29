# ACVM React Native (iOS)

Native module exposing Noir ACVM to React Native via a Rust static library packaged into a vendored
XCFramework.

acvm-repo's git commit: 5b65f9637e

## Prerequisites

- Xcode + Command Line Tools
- Rust toolchain with Apple targets installed:
  - rustup target add aarch64-apple-ios-sim aarch64-apple-ios aarch64-apple-darwin
- Optional caching for faster rebuilds: brew install sccache
- Layout assumption: this package expects `packages/mobile/acvm-repo` to exist (path dependencies in
  `native/rust/Cargo.toml`).

## Build scripts

- Build iOS Simulator slice (used by Expo/Dev):

```bash
pnpm run build:ios:sim
```

- Build iOS Device slice (Release):

```bash
pnpm run build:ios
```

- Build macOS slice (optional):

```bash
pnpm run build:mac
```

- Build full XCFramework (requires both iOS slices present):

```bash
pnpm run build:xcframework
```

Artifacts:

- build/<triple>/<mode>/libacvmrn.a
- XCFrameworks/ACVMRN.xcframework (once both iOS slices exist)

## Notes

- We use Rust-only caching via RUSTC_WRAPPER=sccache. No CC/CXX are set, as acvm-repo has no C/C++
  deps.
- The Swift bridge imports the module with import ACVMRN and calls C symbols exposed in
  native/rust/include/acvmrn.h.
- The CocoaPods spec (acvm-rn.podspec) venders XCFrameworks/ACVMRN.xcframework and is invoked by the
  app's Podfile preinstall hook if the framework is missing.

## Wallet-Mobile integration

From packages/mobile/wallet-mobile/ios:

```bash
pod install
```

The Podfile will build the XCFramework if it does not exist by running:

```bash
pnpm --prefix ../acvm_rn_js run build:xcframework
```

Ensure you have built at least the simulator slice beforehand for faster installs:

```bash
pnpm --prefix ../acvm_rn_js run build:ios:sim
```

## Troubleshooting

- If symbols are not found in Swift, ensure XCFrameworks/ACVMRN.xcframework exists and acvmrn.h is
  present under native/rust/include/.
- If you see SDK-related compile errors, verify xcrun --sdk iphonesimulator --show-sdk-path and
  xcrun --sdk iphoneos --show-sdk-path work, and that the script exports SDKROOT automatically.
- For first builds, compilation may be slow; subsequent builds will hit the sccache cache and be
  much faster.
