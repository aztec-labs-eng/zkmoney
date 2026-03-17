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
export BARRETENBERG_VERSION="4.0.0-devnet.2-patch.1"
```

This allows `barretenberg-rs/build.rs` to download the correct prebuilt static library assets for the target.

## Platform support

- iOS device (arm64): supported
- iOS simulator (arm64): supported
- Android: not implemented in this fork
