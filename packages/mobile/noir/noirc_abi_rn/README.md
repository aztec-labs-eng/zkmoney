# Noir ABI React Native (iOS)

React Native JSI bindings for Noir ABI functions, using zero-copy ArrayBuffer communication for
optimal performance.

## Architecture

```
JavaScript (React Native)
    ↓ JSI (zero-copy ArrayBuffers)
Objective-C++ (NoircAbiRN.mm)
    ↓ C ABI (extern "C" functions)
Rust (libnoircabirn.a via NoircAbiRN.xcframework)
    ↓ FFI
Noir ABI (noir-lang/noir)
```

## Prerequisites

- Xcode + Command Line Tools
- Rust toolchain with Apple targets installed:
  - rustup target add aarch64-apple-ios-sim aarch64-apple-ios aarch64-apple-darwin
- Optional caching for faster rebuilds: brew install sccache

## Build scripts

Build iOS Simulator slice (used by Expo/Dev):

```bash
pnpm run build:ios:sim
```

Build iOS Device slice (Release):

```bash
pnpm run build:ios
```

Build macOS slice (optional):

```bash
pnpm run build:mac
```

Build full XCFramework (requires both iOS slices present):

```bash
pnpm run build:xcframework
```

Artifacts:

- build/<triple>/<mode>/libnoircabirn.a
- XCFrameworks/NoircAbiRN.xcframework (once both iOS slices exist)

## Files

- **ios/NoircAbiRN.h** - Header declaring the JSI module interface
- **ios/NoircAbiRN.mm** - Objective-C++ implementation with JSI bindings and C FFI calls
- **native/rust/include/noircabirn.h** - C header for Rust FFI functions
- **native/rust/src/lib.rs** - Rust implementation of ABI encode/decode

## API

### TypeScript API

```typescript
import { abiEncode, abiDecode, serializeWitness, Abi } from "@aztec/noir-noirc_abi"

// Encode inputs to witness map
const witnessMap = await abiEncode(abi, inputs)

// Decode witness - accepts both WitnessMap and Uint8Array (binary)
// When passing binary witness (Uint8Array), it skips hex→binary conversion (faster!)
const { inputs, return_value } = await abiDecode(abi, witnessMap)
const result = await abiDecode(abi, binaryWitness) // Also works with Uint8Array

// Serialize witness for proving
const serialized = await serializeWitness(witnessMap)
```

## Notes

- Uses JSI for zero-copy ArrayBuffer communication (no JSON serialization overhead)
- MessagePack encoding for efficient data transfer
- Binary witness format for 10-20x faster witness encoding/decoding
- The CocoaPods spec (noirc-abi-rn.podspec) vendors XCFrameworks/NoircAbiRN.xcframework

## Wallet-Mobile integration

From packages/mobile/wallet-mobile/ios:

```bash
pod install
```

The Podfile will build the XCFramework if it does not exist by running:

```bash
pnpm --prefix ../noirc_abi_rn run build:xcframework
```

## Troubleshooting

- If symbols are not found, ensure XCFrameworks/NoircAbiRN.xcframework exists and noircabirn.h is
  present under native/rust/include/.
- If you see SDK-related compile errors, verify xcrun --sdk iphonesimulator --show-sdk-path and
  xcrun --sdk iphoneos --show-sdk-path work.
- For first builds, compilation may be slow; subsequent builds will hit the sccache cache.
