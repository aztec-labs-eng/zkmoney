# ACVM React Native (iOS)

React Native JSI bindings for Noir ACVM, using zero-copy ArrayBuffer communication for optimal
performance.

## Architecture

```
JavaScript (React Native)
    ↓ JSI (zero-copy ArrayBuffers)
Objective-C++ (ACVMRN.mm)
    ↓ C ABI (extern "C" functions)
Rust (libacvmrn.a via ACVMRN.xcframework)
    ↓ FFI
ACVM (noir-lang/noir)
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

- build/<triple>/<mode>/libacvmrn.a
- XCFrameworks/ACVMRN.xcframework (once both iOS slices exist)

## Files

- **ios/ACVMRN.h** - Header declaring the JSI module interface
- **ios/ACVMRN.mm** - Objective-C++ implementation with JSI bindings and C FFI calls
- **native/rust/include/acvmrn.h** - C header for Rust FFI functions
- **native/rust/src/lib.rs** - Rust implementation of ACVM circuit execution

## API

### TypeScript API

```typescript
import {
  beginExecuteUserCircuit,
  resumeExecuteUserCircuit,
  executeProtocolCircuit,
  executeCircuit,
} from "@aztec/noir-acvm_js"

// Execute a protocol circuit (no oracle calls)
const result = await executeProtocolCircuit(acirBytes, witnessPairs)
// Returns: { witnessBinary: Uint8Array, durationMs: number }

// Execute a user circuit with oracle calls
const witness = await executeCircuit(program, initialWitness, foreignCallHandler)
```

## Notes

- Uses JSI for zero-copy ArrayBuffer communication (no JSON serialization overhead)
- MessagePack encoding for efficient data transfer
- Binary witness format for 10-20x faster witness encoding/decoding
- The CocoaPods spec (acvm-rn.podspec) vendors XCFrameworks/ACVMRN.xcframework

## Wallet-Mobile integration

From packages/mobile/wallet-mobile/ios:

```bash
pod install
```

The Podfile will build the XCFramework if it does not exist by running:

```bash
pnpm --prefix ../acvm_rn_js run build:xcframework
```

## Troubleshooting

- If symbols are not found, ensure XCFrameworks/ACVMRN.xcframework exists and acvmrn.h is present
  under native/rust/include/.
- If you see SDK-related compile errors, verify xcrun --sdk iphonesimulator --show-sdk-path and
  xcrun --sdk iphoneos --show-sdk-path work.
- For first builds, compilation may be slow; subsequent builds will hit the sccache cache.
