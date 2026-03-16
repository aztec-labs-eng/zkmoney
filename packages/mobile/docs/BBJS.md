# bb-rn.js

React Native JSI module for Barretenberg cryptography, replacing upstream `@aztec/bb.js` WASM
implementation with native Rust code.

---

## Overview

`bb-rn.js` is a purpose-built fork of `@aztec/bb.js` for React Native mobile applications. It
replaces WASM-based cryptography with **native Rust code via JSI (JavaScript Interface)**, providing
zero-copy data transfers and significantly better performance on mobile devices.

### Architecture

```
JavaScript (React Native)
    ↓ JSI (zero-copy ArrayBuffers)
Objective-C++ (BBRN.mm)
    ↓ C ABI (bbrn.h)
Rust (libbbrn.a - native static library)
    ↓ FFI
C++ Barretenberg
```

### Key Differences from Upstream

| Aspect            | Upstream `@aztec/bb.js`                       | Mobile `bb-rn.js`                              |
| ----------------- | --------------------------------------------- | ---------------------------------------------- |
| **Runtime**       | WASM (browser/Node.js)                        | Native Rust via JSI                            |
| **API Class**     | `Barretenberg` / `BarretenbergSync`           | `BarretenbergNative` / `BarretenbergApiNative` |
| **CRS Loading**   | IndexedDB cache (browser) / filesystem (Node) | iOS app bundle + filesystem cache              |
| **Threading**     | Web Workers / Comlink                         | Single-threaded JSI calls                      |
| **Data Transfer** | Serialization across boundaries               | Zero-copy ArrayBuffer sharing                  |

---

## API

### BarretenbergApiNative

The main API class for cryptographic operations:

```typescript
import { BarretenbergApiNative } from "@aztec/bb.js"

const api = new BarretenbergApiNative()

// Hashing
const hash = await api.poseidon2Hash(inputs)
const pedersenHash = await api.pedersenHash(inputs, 0)
const blake2s = await api.blake2s(data)

// Signatures
const pubKey = await api.schnorrComputePublicKey(privateKey)
const sig = await api.schnorrConstructSignature(msg, privateKey)
const valid = await api.schnorrVerifySignature(msg, pubKey, sigS, sigE)

// Encryption
const ciphertext = await api.aesEncryptBufferCbc(plaintext, iv, key, length)
const plaintext = await api.aesDecryptBufferCbc(ciphertext, iv, key, length)

// Elliptic curve operations
const point = await api.eccGrumpkinMul(basePoint, scalar)
const sum = await api.eccGrumpkinAdd(point1, point2)

// Client IVC proving
const [proof] = await api.acirProveAztecClient(rawStepsMsgpack)
```

Notes:

- `acirProveAztecClient()` returns a tuple `[proof, vk]` for API compatibility, but **the VK result is currently unused**
  by the mobile stack and may be empty.
- The implementation defensively handles `Uint8Array` views that do **not** span their whole backing buffer
  (non-zero `byteOffset`) by slicing the exact region before passing to Nitro/JSI.

### CRS Loading

CRS (Common Reference String) files are loaded from the iOS app bundle for fast initialization:

```typescript
import { Crs, GrumpkinCrs, BarretenbergApiNative } from "@aztec/bb.js"

const api = new BarretenbergApiNative()

// BN254 CRS (for proving)
await Crs.new(2 ** 20, onProgress, api)

// Grumpkin CRS (for encryption)
await GrumpkinCrs.new(2 ** 16 + 1, onProgress, api)
```

The CRS loader:

1. First checks for bundled `.local` files in the iOS app bundle (fast path)
2. Falls back to network download with filesystem caching via `react-native-fs`

---

## File Structure

```
bb-rn.js/
├── src/
│   ├── barretenberg/          # BarretenbergNative singleton wrapper
│   │   └── index.ts
│   ├── barretenberg_api/      # JSI-based native API
│   │   ├── index.ts
│   │   └── native.ts          # BarretenbergApiNative class
│   ├── crs/
│   │   └── rn/                # React Native CRS with bundle support
│   │       ├── index.ts
│   │       └── cached_net_crs.ts
│   └── types/                 # Type definitions
├── ios/
│   ├── BBRN.h                 # JSI interface header
│   └── BBRN.mm                # Objective-C++ JSI implementation
└── native/
    ├── Rust/                  # Rust source code
    │   └── src/
    │       ├── lib.rs
    │       ├── local_srs.rs
    │       └── witness_processing.rs
    ├── Frameworks/            # Pre-built XCFramework
    │   └── BBRN.xcframework/
    └── Scripts/               # Build scripts
```

---

## Relationship to upstream `@aztec/bb.js`

Upstream `@aztec/bb.js` is a WASM-based implementation used in browser/Node environments. On mobile,
we cannot rely on WASM performance/compatibility, and we also want to avoid repeated bridge crossings.

### Architecture Shift

The upstream direction is toward a backend model that can route requests across different runtimes
(WASM, workers, native IPC). Our mobile implementation follows the same **high-level contract** (prove
client IVC / Chonk) but replaces the backend with **direct JSI calls** into native Rust.

### Why We're Not Migrating to 3.0.0 Architecture

Our JSI-based architecture is more efficient for mobile:

**3.0.0 Pattern (Multiple RPC Calls):**

```typescript
api.clientIvcStart({ numCircuits }) // RPC call 1
api.clientIvcLoad({ circuit }) // RPC call 2
api.clientIvcAccumulate({ witness }) // RPC call 3
await api.clientIvcProve({}) // RPC call N
```

**Our Pattern (Single JSI Call):**

```typescript
const [proof, vk] = await api.acirProveAztecClient(rawStepsMsgpack)
```

The single native call internally performs: decompress bytecode, serialize witnesses, run the full
chonk loop (start/load/accumulate/prove), and verify the proof locally (as a sanity check) -- matching
the upstream `AztecClientBackend.prove()` contract.

Benefits:

1. **No msgpack overhead**: JSI provides direct native access
2. **Fewer bridge crossings**: Single call minimizes JSI overhead
3. **Native witness processing**: Decompression and parsing happen in native Rust (~4s saved)
4. **Simpler deployment**: No external `bb` binary or IPC setup needed
5. **Built-in verification**: Proof is verified before returning, catching errors early

---

## Integration

### With Foundation

The mobile foundation fork uses `BarretenbergApiNative` for crypto operations. See
[FOUNDATION.md](./FOUNDATION.md).

### With Prover

The `BBRNPrivateKernelProver` uses `BarretenbergApiNative` directly for proof generation. See
[PROVER.md](./PROVER.md).

---

## Performance

| Operation          | Upstream (WASM) | Mobile (JSI) | Improvement      |
| ------------------ | --------------- | ------------ | ---------------- |
| CRS loading        | seconds-scale (device-dependent) | ~180-220ms | large            |
| Witness processing | JavaScript      | Native Rust  | ~4s faster       |
| Gzip decompression | pako.js         | native       | 10-30x faster    |
| Hex parsing        | JS string ops   | native       | 50x faster       |

