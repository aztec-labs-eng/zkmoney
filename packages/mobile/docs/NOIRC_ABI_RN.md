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
├── native/
│   └── rust/
│       ├── src/lib.rs        # Rust ABI bindings
│       ├── Cargo.toml
│       └── include/noircabirn.h  # C ABI header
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
pnpm run build:xcframework
```

Requires:

- Xcode + Command Line Tools
- Rust toolchain with Apple targets:
  ```bash
  rustup target add aarch64-apple-ios-sim aarch64-apple-ios
  ```
- Optional: `sccache` for faster rebuilds

