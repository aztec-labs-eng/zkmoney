# Noir ABI React Native (iOS)

Native module exposing Noir ABI functions to React Native via a Rust static library packaged into a
vendored XCFramework.

Noir git commit: 5b65f9637e

## Prerequisites

- Xcode + Command Line Tools
- Rust toolchain with Apple targets installed:
  - rustup target add aarch64-apple-ios-sim aarch64-apple-ios aarch64-apple-darwin
- Optional caching for faster rebuilds: brew install sccache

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

- build/<triple>/<mode>/libnoircabirn.a
- XCFrameworks/NoircAbiRN.xcframework (once both iOS slices exist)

## Notes

- We use Rust-only caching via RUSTC_WRAPPER=sccache.
- The Swift bridge imports the module and calls C symbols exposed in
  native/rust/include/noircabirn.h.
- The CocoaPods spec (noirc-abi-rn.podspec) vendors XCFrameworks/NoircAbiRN.xcframework and is
  invoked by the app's Podfile preinstall hook if the framework is missing.

## Wallet-Mobile integration

From packages/mobile/wallet-mobile/ios:

```bash
pod install
```

The Podfile will build the XCFramework if it does not exist by running:

```bash
pnpm --prefix ../noirc_abi_rn run build:xcframework
```

Ensure you have built at least the simulator slice beforehand for faster installs:

```bash
pnpm --prefix ../noirc_abi_rn run build:ios:sim
```

## API

This package provides full API parity with `@aztec/noir-noirc_abi`:

- `serializeWitness(witnessMap)` - Serialize witness to binary format
- `abiDecodeError(abi, payload)` - Decode error from assertion payload
- `abiEncode(abi, inputs)` - Encode inputs according to ABI
- `abiDecode(abi, witnessMap)` - Decode witness according to ABI
- `Abi` class with `fromBuffer`, `encode`, `decode` methods
- `InputMap` class
- Default export `initAbi()` (no-op in RN)

## Troubleshooting

- If symbols are not found in Swift, ensure XCFrameworks/NoircAbiRN.xcframework exists and
  noircabirn.h is present under native/rust/include/.
- If you see SDK-related compile errors, verify xcrun --sdk iphonesimulator --show-sdk-path and
  xcrun --sdk iphoneos --show-sdk-path work.
- For first builds, compilation may be slow; subsequent builds will hit the sccache cache and be
  much faster.
