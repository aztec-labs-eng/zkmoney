---
title: bb-rn.js
---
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
Objective-C++ (HybridBBRN.mm)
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

`BarretenbergSync` is re-exported as a **mostly fail-loud shim** (`src/barretenberg/index.ts`).
Two methods are real: `bn254FrSqrt` / `bn254FqSqrt` are pure-JS Tonelli-Shanks
(`src/barretenberg/sync_sqrt.ts`, RN-free and Node-testable) because upstream foundation's
`Fr/Fq.sqrt` drive them synchronously during tagged-log sync (grumpkin point y-recovery — grumpkin's
base field is BN254 Fr). Everything else throws a clear error rather than leaving the import
`undefined`; the notable dormant caller is stdlib `ChonkProof.fromCompressedBytes`, a path
unreachable on-device (the native prover emits uncompressed proofs). If a compressed ChonkProof ever
must be decompressed on-device, add a synchronous native `chonkDecompressProof` binding (Rust-v5
crate + BBRN nitro spec) and back the shim with it.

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
│   ├── HybridBBRN.hpp         # JSI interface header
│   └── HybridBBRN.mm          # Objective-C++ JSI implementation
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
[FOUNDATION.md](FOUNDATION.md).

### With Prover

The `BBRNPrivateKernelProver` uses `BarretenbergApiNative` directly for proof generation. See
[native-prover.md](native-prover.md).

---

## Performance

| Operation          | Upstream (WASM) | Mobile (JSI) | Improvement      |
| ------------------ | --------------- | ------------ | ---------------- |
| CRS loading        | seconds-scale (device-dependent) | ~180-220ms | large            |
| Witness processing | JavaScript      | Native Rust  | ~4s faster       |
| Gzip decompression | pako.js         | native       | 10-30x faster    |
| Hex parsing        | JS string ops   | native       | 50x faster       |

---

## Version Bump / Migration Guide

When upgrading to a new Aztec SDK version, follow these steps. This guide targets the current v5
crate under `native/Rust-v5`; `native/Rust` is the frozen v4 compatibility tree and must not be
changed by a v5 bump. See [generations.md](generations.md).

### 1. Resolve the exact Noir commit

> **CRITICAL: Always use the exact submodule commit hash, never a Noir git tag.**
>
> The Aztec monorepo pins noir via a git submodule. The submodule commit often contains
> post-release changes (e.g. serialization format changes) that are NOT in the corresponding
> Noir release tag. Using the tag instead of the commit will cause silent incompatibilities —
> for example, the `v1.0.0-beta.18` tag still uses bincode serialization, but the pinned
> submodule commit (also labeled beta.18) switched to msgpack-only. The `bb` postprocessor
> writes artifacts in the submodule's format, so the mobile ACVM must match it exactly.

```bash
# Get the exact noir commit pinned by the target aztec-packages tag
cd /path/to/aztec-packages
git ls-tree v<TARGET_VERSION> noir/noir-repo
# Output: 160000 commit <NOIR_COMMIT_HASH>    noir/noir-repo

# Verify which noir release it corresponds to (informational only — do NOT use this tag)
git show <NOIR_COMMIT_HASH>:.release-please-manifest.json
# e.g. { ".": "1.0.0-beta.18" }
```

### 2. Update `Cargo.toml`

**File:** `native/Rust-v5/Cargo.toml`

Use the **commit hash** from step 1, not a version tag:

```toml
[package]
version = "<TARGET_VERSION>"          # e.g. "5.x.y"

[dependencies]
barretenberg-rs = { version = "<TARGET_VERSION>", ... }
acir = { git = "...", rev = "<NOIR_COMMIT_HASH>" }
acvm = { git = "...", rev = "<NOIR_COMMIT_HASH>" }
```

### 3. Pin transitive dependencies if needed

After changing the noir rev, some transitive crates may resolve to incompatible versions.
The most common offender is `keccak` — the stable release removes `f1600()` which noir needs.

**Check noir's own `Cargo.lock`** at the target commit:

```bash
cd /path/to/aztec-packages/noir/noir-repo
git show <NOIR_COMMIT_HASH>:Cargo.lock | grep -A 3 'name = "keccak"'
```

Pin only what breaks:

```toml
# Example: keccak stable 0.2.0 removed f1600; noir needs the RC
keccak = "=0.2.0-rc.1"
```

Most RustCrypto crates (k256, p256, elliptic-curve, etc.) should resolve correctly without
pins when using the right noir commit. Only add pins if `cargo check` fails.

### 4. Regenerate `Cargo.lock`

```bash
cd native/Rust-v5
rm Cargo.lock
cargo generate-lockfile
cargo check   # verify it compiles
```

### 5. Check for Rust API changes

Noir crate APIs can change between versions. Common breaking changes:

- `Bn254BlackBoxSolver` — unit struct vs tuple struct (check constructor)
- `ACVM::new()` — parameter list changes
- `ForeignCallResult` — field renames
- ACIR serialization format — bincode vs msgpack (determined by the noir commit, not the tag)

Run `cargo check` and fix any compilation errors before building.

### 6. Update `package.json` version

Bump the version field if tracking Aztec versions there.

### 7. Rebuild

```bash
pnpm build:native   # builds ios_sim + ios + creates XCFramework
```

### 8. Run bb-rn-tester parity tests

> **MANDATORY** — do not consider a version bump complete without passing parity tests.

Re-generate fixtures from the new upstream bb.js and run the test app:

```bash
cd packages/mobile/bb-rn-tester/scripts
npm install                    # picks up new @aztec/bb.js version
npm run generate               # re-generate WASM reference fixtures

cd ..
npx expo run:ios --device      # rebuild app with new native modules
# Tap "Run Tests" — all tests must pass
```

This catches serialization regressions, API changes, and native implementation bugs that would
otherwise only surface at runtime during proving or transaction flows.

### 9. Verify

- `cargo check` passes for both targets
- XCFramework created successfully
- iOS app builds and runs with new version
- Contract artifact deserialization works (test with an actual circuit execution)
- **bb-rn-tester parity tests pass** (step 8)

### Version Map (current)

| Component       | Version                                    | Notes                           |
| --------------- | ------------------------------------------ | ------------------------------- |
| Aztec SDK       | v5.0.1                    | Tag in aztec-packages           |
| Noir commit     | `c57152f91260ecdb9faad4efc20abb14b6d2ece7`  | Submodule at v5.0.1, NOT the tag  |
| Noir label      | 1.0.0-beta.22                              | Informational only              |
| barretenberg-rs | 5.0.1                     | Must match SDK version          |
| bbrn crate      | 5.0.1                                      | Follows SDK version             |
