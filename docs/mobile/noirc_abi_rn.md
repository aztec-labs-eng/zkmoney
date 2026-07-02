---
title: noirc_abi_rn
---
# noirc_abi_rn

React Native JSI native module for Noir ABI encoding/decoding.

---

## Overview

`noirc_abi_rn` provides native Rust bindings to the Noir ABI encoder/decoder, exposed to JavaScript
via JSI (JavaScript Interface) for zero-copy data transfer.

### Architecture

```
JavaScript (React Native)
    ↓ JSI (zero-copy ArrayBuffers)
Objective-C++ (NoircAbiRN.mm)
    ↓ C ABI (extern "C" functions)
Rust (libnoircabirn.a via NoircAbiRN.xcframework)
    ↓ FFI
Noir ABI (noir-lang/noir)
```

---

## Usage

The package is aliased to `@aztec/noir-noirc_abi` in the mobile workspace:

```typescript
import { abiEncode, abiDecode, serializeWitness, type Abi } from "@aztec/noir-noirc_abi"

// Encode inputs to witness map
const witnessMap = await abiEncode(abi, inputs)

// Decode witness - accepts both WitnessMap and Uint8Array (binary)
const { inputs, return_value } = await abiDecode(abi, witnessMap)

// Binary witness path (faster - skips hex→binary conversion)
const result = await abiDecode(abi, binaryWitness)

// Serialize witness for proving
const serialized = await serializeWitness(witnessMap)
```

---

## API

### abiEncode

Encode JavaScript inputs to witness map format:

```typescript
async function abiEncode(
  abi: Abi,
  inputs: Record<string, unknown>,
): Promise<Map<number, string>>
```

### abiDecode

Decode witness to JavaScript values:

```typescript
async function abiDecode(
  abi: Abi,
  witness: Map<number, string> | Uint8Array,
): Promise<{
  inputs: Record<string, unknown>
  return_value: unknown
}>
```

### serializeWitness

Serialize witness map to binary format:

```typescript
async function serializeWitness(
  witness: Map<number, string>,
): Promise<Uint8Array>
```

---

## Known Limitations

### abiDecodeError is a stub (no ABI decoding)

Upstream uses `abiDecodeError` to decode assertion payloads from failed circuit executions (see
`aztec-packages/yarn-project/simulator/src/private/acvm_wasm.ts`).

**Impact:**

On mobile, `abiDecodeError` currently returns a basic string containing the selector, but does not
perform full ABI decoding of the payload. Errors may therefore be less descriptive than upstream
in some failure modes.

---

## File Structure

```
noirc_abi_rn/
├── src/
│   └── index.ts              # TypeScript API
├── ios/
│   ├── NoircAbiRN.h          # JSI interface header
│   └── NoircAbiRN.mm         # Objective-C++ JSI implementation
├── cpp/
│   └── NoircAbiRNBindings.{hpp,cpp}  # Portable C++ JSI bindings (std::thread, used on Android)
├── android/                  # Gradle + CMake module (com.noircabirn, fbjni CallInvokerHolder)
├── native/
│   ├── rust/
│   │   ├── src/lib.rs        # Rust ABI bindings
│   │   ├── Cargo.toml
│   │   └── native/rust/include/noircabirn.h  # C ABI header
│   └── Android/              # Android static libs (libs/<abi>/libnoirc_abi_rn.a)
├── XCFrameworks/
│   └── NoircAbiRN.xcframework/   # Pre-built iOS framework
└── noirc-abi-rn.podspec      # CocoaPods spec
```

---

## Performance

| Feature | Benefit |
|---------|---------|
| Zero-copy ArrayBuffers | No JSON serialization overhead |
| Binary witness input | 10-20x faster when using `Uint8Array` |
| MessagePack encoding | Efficient data transfer |
| Native execution | Faster than WASM |

When passing binary witness (`Uint8Array`) to `abiDecode`, it skips the expensive hex→binary
conversion that would otherwise happen (~130ms saved per decode).

---

## Building

Build scripts (from `packages/mobile/noir/noirc_abi_rn`):

```bash
# iOS Simulator
pnpm run build:ios:sim

# iOS Device
pnpm run build:ios

# Full XCFramework
pnpm run build:native

# Android static libs (arm64-v8a; x86_64 pending)
pnpm run build:native:android
```

Requires:

- Xcode + Command Line Tools
- Rust toolchain with Apple targets:
  ```bash
  rustup target add aarch64-apple-ios-sim aarch64-apple-ios
  ```
- Optional: `sccache` for faster rebuilds

### Android

The Android module (`android/`, `com.noircabirn.NoircAbiRNPackage`) installs the shared `cpp/`
JSI bindings (std::thread instead of GCD) through an fbjni `CallInvokerHolder` JNI adapter.
Building the Rust static lib requires `cargo-ndk` and the Android targets
(`rustup target add aarch64-linux-android`); output is staged in `native/Android/libs/<abi>/`.

---

## Version Bump / Migration Guide

When upgrading to a new Aztec SDK version, follow these steps.

### 1. Resolve the exact Noir commit

See [BBJS.md § Resolve the exact Noir commit](bb-rn-js.md#1-resolve-the-exact-noir-commit) for
the full process. **Always use the exact submodule commit hash, never a Noir git tag** — the tag
and the submodule can point to different commits with incompatible serialization formats.

### 2. Update `Cargo.toml`

**File:** `native/rust/Cargo.toml`

Update all noir git dependencies to the **commit hash** from step 1:

```toml
[package]
version = "<TARGET_VERSION>"

[dependencies]
noirc_abi = { git = "...", rev = "<NOIR_COMMIT_HASH>", ... }
acir = { git = "...", rev = "<NOIR_COMMIT_HASH>", ... }
acir_field = { git = "...", rev = "<NOIR_COMMIT_HASH>", ... }
acvm = { git = "...", rev = "<NOIR_COMMIT_HASH>", ... }
iter-extended = { git = "...", rev = "<NOIR_COMMIT_HASH>", ... }
noirc_printable_type = { git = "...", rev = "<NOIR_COMMIT_HASH>", ... }
```

### 3. Pin transitive dependencies if needed

Check noir's `Cargo.lock` at the target commit and pin only what breaks. See
[BBJS.md § Pin transitive dependencies](bb-rn-js.md#3-pin-transitive-dependencies-if-needed).
Typically only `keccak` needs pinning.

### 4. Regenerate `Cargo.lock`

```bash
cd native/rust
rm Cargo.lock
cargo generate-lockfile
cargo check
```

### 5. Check for Rust API changes

Common breaking changes between Noir versions:

- `noirc_abi::Abi` — field additions/renames
- `InputMap` / `WitnessMap` — type changes
- Serialization format changes in `noirc_abi::encode`/`decode`

Run `cargo check` and fix compilation errors.

### 6. Rebuild

```bash
pnpm build:native   # builds ios_sim + ios + creates XCFramework
```

### 7. Verify

- `cargo check` passes
- XCFramework created successfully
- `abiEncode`/`abiDecode` round-trip correctly with new contract artifacts

### Version Map (current)

| Component         | Version                                    | Notes                          |
| ----------------- | ------------------------------------------ | ------------------------------ |
| Aztec SDK         | v4.3.0                                     | Tag in aztec-packages          |
| Noir commit       | `1d9727a6e0a9df75a71bb9c87daacbe30659ba09`  | Submodule at v4.3.0, NOT the tag |
| Noir label        | 1.0.0-beta.18                              | Informational only             |
| noirc_abi_rn crate| 4.3.0                                      | Follows SDK version            |

