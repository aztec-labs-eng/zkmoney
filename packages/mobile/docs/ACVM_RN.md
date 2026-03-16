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
): Promise<ExecutionResult>

async function resumeExecuteUserCircuit(
  token: string,
  responses: ForeignCallOutput[],
): Promise<ExecutionResult>

type ExecutionResult = {
  done: boolean
  requests: OracleRequest[]
  token: string
  partialWitness: Map<number, string>
  returnWitness: number[]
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
├── native/
│   └── rust/
│       ├── src/lib.rs        # Rust ACVM bindings
│       ├── Cargo.toml
│       └── include/acvmrn.h  # C ABI header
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

# Full XCFramework
pnpm run build:xcframework
```

Requires:

- Xcode + Command Line Tools
- Rust toolchain with Apple targets:
  ```bash
  rustup target add aarch64-apple-ios-sim aarch64-apple-ios
  ```
- Optional: `sccache` for faster rebuilds

