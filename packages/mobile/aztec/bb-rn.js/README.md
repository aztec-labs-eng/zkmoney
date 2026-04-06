# bb-rn.js (`@aztec/bb.js` mobile fork)

React Native (iOS) native bindings for Barretenberg cryptography and ClientIVC/Chonk proving.

This package is wired into the mobile workspace via `pnpm.overrides` so that imports of `@aztec/bb.js` resolve to this implementation instead of the upstream WASM + multi-backend implementation.

## What this is

- A **mobile-first** fork of `@aztec/bb.js` designed for React Native.
- Exposes a **byte-oriented** API surface (`ArrayBuffer` in/out) via **Nitro Modules** (JSI).
- Provides a **single-call proving entrypoint** (`chonkProve`) that avoids "N RPC calls" patterns.

## Why this exists (high-level)

React Native has different performance constraints than Node/browser:

- WASM is not a good default for heavy proving workloads on mobile.
- Crossing JS↔native boundaries frequently (even with JSI) adds fixed overhead.
- Encoding/decoding large structured objects repeatedly can become a significant tax.

So the guiding principle here is:

- **Minimize boundary crossings**
- **Send bytes, not rich JS object graphs**
- **Do heavy preprocessing in native code**

## Architecture

```
JavaScript (React Native)
    ↓ Nitro/JSI (zero-copy ArrayBuffers)
Objective-C++ / Nitro bridge
    ↓ C ABI
Rust (staticlib, packaged as XCFramework)
    ↓ FFI / C API
Barretenberg (C++)
```

## Proving: why we keep a one-shot native call

Upstream bb.js (and bbapi) expose proving as a sequence of commands (start/load/accumulate/prove). That model is great for generality and codegen, but it tends to perform poorly in RN if driven from JS because it encourages:

- multiple JS↔native calls per proof,
- msgpack packing/unpacking per call,
- repeated allocations and object materialization.

Instead, `bb-rn.js` keeps **one native entrypoint** for the hot path:

- JS packs all execution steps once
- Native code does:
  - decompression (bytecode),
  - witness conversion/serialization,
  - Chonk accumulation + prove,
  - IVC verification key computation (from the last/hiding circuit),
  - local proof verification (fails fast if the proof is invalid),
  - and returns the final proof payload + VK bytes

This is the "batch everything, prove, and verify" approach -- matching the upstream `AztecClientBackend.prove()` contract where the proof is cryptographically verified before being returned to the caller.

## Binary witness strategy (mobile optimization)

For both witgen and proving, we prefer a compact binary representation when possible:

- Each witness entry is encoded as:
  - **4 bytes**: witness index (big-endian u32)
  - **32 bytes**: field element bytes

This format is:

- fast to produce/consume,
- compact to transfer,
- avoids expensive JS-side hex parsing and msgpack encoding of large maps.

Where available (e.g. native ACVM protocol execution), we can thread this `witnessBinary` through and skip reconstructing it from a `Map`.

## Relationship to bbapi / barretenberg-rs

This package is intentionally **not** a direct drop-in of the upstream "bbapi RPC interface" into JS.

Instead, when migrating to Barretenberg v4, the native Rust layer can use:

- `barretenberg-rs` (FFI backend) -> `bbapi(...)` (C API) -> Barretenberg C++

...while still exposing a stable mobile-focused Nitro/JSI API in JS.

In other words: **bbapi can be used under the hood**, but we avoid exposing its stepwise RPC shape across the RN boundary for performance reasons.

## JS usage

In the mobile workspace, you typically import from `@aztec/bb.js` (overridden to this fork):

```ts
import { BarretenbergApiNative, Crs, GrumpkinCrs } from '@aztec/bb.js';

const api = new BarretenbergApiNative();

await Crs.new(2 ** 20, undefined, api);
await GrumpkinCrs.new(2 ** 16 + 1, undefined, api);

const hash = await api.poseidon2Hash(inputs);
```

Proving is called from the mobile prover package by packing steps once and calling the one-shot native prover.

## Building (iOS)

- JS/TS build:

```bash
pnpm build
```

- Native build (XCFramework):

```bash
pnpm build:native
```

When using `barretenberg-rs` with the FFI backend, the build can be pinned to a Barretenberg release by exporting:

```bash
export BARRETENBERG_VERSION="4.1.0-rc.4"
```

This allows `barretenberg-rs/build.rs` to download the correct prebuilt static library assets for the target.

## Testing (bb-rn-tester)

A standalone React Native test app at `packages/mobile/bb-rn-tester/` verifies that all bb-rn.js
methods produce identical outputs to the upstream WASM `@aztec/bb.js`.

**How it works:**

1. `scripts/generate-fixtures.ts` runs all methods via upstream bb.js (WASM in Node.js) with
   deterministic inputs and writes JSON fixtures
2. The React Native app loads these fixtures, runs the same operations via bb-rn.js (JSI/Rust),
   and compares outputs byte-for-byte

**Coverage:** pedersen, poseidon2, blake2s, AES, grumpkin, secp256k1, ECDSA k1/r1, schnorr,
BN254 field ops, BN254 G1 mul/isOnCurve, plus self-consistency tests for bb-rn-only methods.

**Running:**

```bash
cd bb-rn-tester/scripts && npm install && npm run generate  # generate WASM fixtures
cd .. && npx expo run:ios --device                          # build & run on device/sim
# Tap "Run Tests" in the app
```

> **IMPORTANT:** bb-rn-tester must be run as part of every version bump. After upgrading
> `barretenberg-rs` or rebuilding native modules, re-generate fixtures and re-run the test
> app to catch serialization regressions, API changes, or native implementation bugs.

### Known upstream issue: `barretenberg-rs` BN254 G2 serialization

`Bn254G2Point` in `barretenberg-rs` is missing `serde_bytes` on its `[Vec<u8>; 2]` fields,
causing msgpack to serialize bytes as integer arrays instead of bin32 blobs. This crashes the
C++ bbapi on deserialization. The fix is to add a `serde_array2_bytes` module (same pattern as
the existing `serde_array4_bytes`). This bug exists in all published versions through 5.0.0.
G2 mul is disabled in `native.ts` until this is fixed upstream.

### Disabled BN254 operations

The following methods throw immediately in `native.ts` because bbapi v4 does not expose them:

- `eccBn254G1Add`, `eccBn254G1Neg`, `eccBn254G1Eq`
- `eccBn254G2Add`, `eccBn254G2Neg`, `eccBn254G2Eq`
- `eccBn254G2Mul` (implemented in bbapi but blocked by upstream serde bug)

None of these are used in the production mobile stack.

## Platform support

- iOS device (arm64): supported
- iOS simulator (arm64): supported
- Android: not implemented in this fork
