---
title: acvm_rn_js
---
# acvm_rn_js

React Native JSI native module for Noir ACVM (Abstract Circuit Virtual Machine), providing circuit
execution capabilities.

---

## Overview

`acvm_rn_js` provides native Rust bindings to the Noir ACVM, exposed to JavaScript via JSI
(JavaScript Interface) for zero-copy data transfer.

Upstream reference (WASM simulator usage): `aztec-packages/yarn-project/simulator/src/private/acvm_wasm.ts`

### Architecture

```
JavaScript (React Native)
    ↓ JSI (zero-copy ArrayBuffers)
Objective-C++ (ACVMRN.mm)
    ↓ C ABI (extern "C" functions)
Rust (libacvmrn.a via ACVMRN.xcframework)
    ↓ FFI
ACVM (noir-lang/noir)
```

---

## Usage

The package is aliased to `@aztec/noir-acvm_js` in the mobile workspace:

```typescript
import {
  beginExecuteUserCircuit,
  resumeExecuteUserCircuit,
  executeProtocolCircuit,
  executeCircuit,
  type ForeignCallHandler,
  type ForeignCallOutput,
} from "@aztec/noir-acvm_js"

// Execute a protocol circuit (no oracle calls)
const result = await executeProtocolCircuit(acirBytes, witnessPairs)
// Returns: { witnessBinary: Uint8Array, durationMs: number }

// Execute a user circuit with oracle calls
const witness = await executeCircuit(program, initialWitness, foreignCallHandler)
```

---

## API

### executeProtocolCircuit

Execute a circuit without foreign calls (oracles):

```typescript
async function executeProtocolCircuit(
  acirBytes: Uint8Array,
  witnessPairs: Array<[number, string]>,
): Promise<{
  witnessBinary: Uint8Array
  durationMs: number
}>
```

### beginExecuteUserCircuit / resumeExecuteUserCircuit

Execute a circuit with foreign call support using pause/resume pattern:

```typescript
async function beginExecuteUserCircuit(
  acirBytes: Uint8Array,
  witnessPairs: Array<[number, string]>,
): Promise<BeginOrResumeResult>

async function resumeExecuteUserCircuit(
  token: string,
  responses: ForeignCallOutput[],
): Promise<BeginOrResumeResult>

type BeginOrResumeResult =
  | {
      done: true
      partialWitness: Array<[number, string]>
      returnWitness: number[]
    }
  | {
      done: false
      token: string
      requests: OracleRequest[]
    }
```

### executeCircuit

High-level wrapper that handles the foreign call loop internally:

```typescript
async function executeCircuit(
  program: Uint8Array,
  initialWitness: Map<number, string>,
  foreignCallHandler: ForeignCallHandler,
): Promise<Map<number, string>>
```

---

## Types

```typescript
type ForeignCallInput = string[]
type ForeignCallOutput = string | string[]
type ForeignCallHandler = (
  name: string,
  inputs: ForeignCallInput[],
) => Promise<ForeignCallOutput[]>

type OracleRequest = {
  name: string
  args: string[][]
}

type ExecutionError = Error & {
  callStack?: string[]
  rawAssertionPayload?: RawAssertionPayload
}
```

---

## File Structure

```
acvm_rn_js/
├── src/
│   └── index.ts              # TypeScript API
├── ios/
│   ├── ACVMRN.h              # JSI interface header
│   └── ACVMRN.mm             # Objective-C++ JSI implementation
├── cpp/
│   └── ACVMRNBindings.{hpp,cpp}  # Portable C++ JSI bindings (std::thread, used on Android)
├── android/                  # Gradle + CMake module (com.acvmrn, fbjni CallInvokerHolder)
├── native/
│   ├── rust/
│   │   ├── src/lib.rs        # Rust ACVM bindings
│   │   ├── Cargo.toml
│   │   └── include/acvmrn.h  # C ABI header
│   └── Android/              # Android static libs (libs/<abi>/libacvmrn.a)
├── XCFrameworks/
│   └── ACVMRN.xcframework/   # Pre-built iOS framework
└── acvm-rn.podspec           # CocoaPods spec
```

---

## Performance

| Feature | Benefit |
|---------|---------|
| Zero-copy ArrayBuffers | No JSON serialization overhead |
| Binary witness format | 10-20x faster witness encoding/decoding |
| MessagePack encoding | Efficient data transfer |
| Native execution | 2-3x faster than WASM |

---

## Building

Build scripts (from `packages/mobile/noir/acvm_rn_js`):

```bash
# iOS Simulator
pnpm run build:ios:sim

# iOS Device
pnpm run build:ios

# Full XCFramework (ios_sim + ios)
pnpm run build:native

# Android static libs (arm64-v8a; x86_64 pending)
sh ./Scripts/build-android.sh all
```

Requires:

- Xcode + Command Line Tools
- Rust toolchain with Apple targets:
  ```bash
  rustup target add aarch64-apple-ios-sim aarch64-apple-ios
  ```
- Optional: `sccache` for faster rebuilds

### Android

The Android module (`android/`, `com.acvmrn.ACVMRNPackage`) installs the shared `cpp/` JSI
bindings (std::thread instead of GCD) through an fbjni `CallInvokerHolder` JNI adapter. Building
the Rust static lib requires `cargo-ndk` and the Android targets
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
acvm = { git = "...", rev = "<NOIR_COMMIT_HASH>", ... }
acir = { git = "...", rev = "<NOIR_COMMIT_HASH>", ... }
blackbox_solver = { git = "...", rev = "<NOIR_COMMIT_HASH>", ... }
bn254_blackbox_solver = { git = "...", rev = "<NOIR_COMMIT_HASH>", ... }
brillig = { git = "...", rev = "<NOIR_COMMIT_HASH>", ... }
brillig_vm = { git = "...", rev = "<NOIR_COMMIT_HASH>", ... }
acir_field = { git = "...", rev = "<NOIR_COMMIT_HASH>", ... }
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

- `Bn254BlackBoxSolver` — constructor signature (unit struct vs tuple struct with `bool`)
- `ACVM::new()` — parameter order/types
- `ACVMStatus` — variant changes
- `ForeignCallResult` — field renames or type changes
- `BlackBoxFunctionSolver` trait — method signature changes

Run `cargo check` and fix compilation errors in `src/lib.rs`.

### 6. Rebuild

```bash
pnpm build:native   # builds ios_sim + ios + creates XCFramework
```

### 7. Verify

- `cargo check` passes
- XCFramework created successfully
- Protocol circuit execution works (no foreign calls)
- User circuit execution works (with oracle/foreign call loop)

### Version Map (current)

| Component      | Version                                    | Notes                          |
| -------------- | ------------------------------------------ | ------------------------------ |
| Aztec SDK      | v4.3.0                                     | Tag in aztec-packages          |
| Noir commit    | `1d9727a6e0a9df75a71bb9c87daacbe30659ba09`  | Submodule at v4.3.0, NOT the tag |
| Noir label     | 1.0.0-beta.18                              | Informational only             |
| acvmrn crate   | 4.3.0                                      | Follows SDK version            |

