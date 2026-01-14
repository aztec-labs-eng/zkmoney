# bb-rn.js — 3.0.0-devnet.20251212 Bump + Nitro + API Expansion Plan

This document is the **bb-rn.js-specific** plan for:

1. **Phase A**: Bumping this fork to match upstream `@aztec/bb.js` changes through **`3.0.0-devnet.20251212`**.
2. **Phase B**: Migrating the JS↔native boundary to **Nitro Modules + Nitrogen codegen**, while keeping the existing Rust/C ABI core.
3. **Phase C**: Adding **missing BB methods** (secp256r1 ECDSA, BN254 G1/G2 ops) that upstream `foundation` uses.

It incorporates the decisions we made:

- **Platform**: iOS-only (no Android in this iteration).
- **API shape**: **stateless** (no native handles / no multi-step pipeline call for now).
- **Priority performance fix**: remove the extra JS-side `ArrayBuffer.slice(...)` copy (target **2→1** copies on input paths).

Related docs:

- **Nitro + copy reduction plan**: `MIGRATION_PLAN.md`
- **Workspace-wide bump plan**: `../../UPGRADE_PLAN.md`
- **Context (why this fork exists)**: `../../docs/BBJS.md`

References (context):

- Expo prebuild / dev-client workflow: `https://docs.expo.dev/workflow/prebuild`
- Nitro vs UniFFI vs alternatives discussion: `https://chatgpt.com/share/693f7e86-115c-8003-b2ec-9c316ed20119`
- **Nitro Modules documentation**: `https://nitro.margelo.com`
- **Nitro GitHub**: `https://github.com/mrousavy/nitro`
- **npm packages**: `react-native-nitro-modules` (runtime), `nitrogen` (codegen CLI)

---

## Goals

- **Keep the current mobile-native architecture** (JSI → ObjC++ → Rust C ABI) during the version bump.
- **Minimize churn** by copying upstream TS-only changes where possible.
- **Reduce copies on hot paths** without introducing handle lifetimes or bigger refactors.
- Land a structure that makes the later Nitro/Nitrogen migration straightforward.

## Non-goals (this plan)

- Android support.
- Switching Rust↔C++ bridge technology (e.g. `cxx`) for the Rust core.
- Adding native-owned buffer handles (see `MIGRATION_PLAN.md` Track 3, intentionally deferred).
- Implementing VK/proof caching in JS (possible follow-up later).
- Renaming **callers** of bb-rn.js (prover, pxe, etc.) — that's workspace-wide, see `../../UPGRADE_PLAN.md`.
- Chonk renames (`clientIvc*` → `chonk*`) for bb-rn.js exports — deferred to **Phase B** (we'll rename when redesigning the Nitro API surface anyway).

---

## Current state (important constraints)

- `native/Rust` is already pinned to `3.0.0-devnet.20251212` (Rust crate version).
- `native/Frameworks/BBRN.xcframework` has already been rebuilt from the new Rust (not yet tested end-to-end).
- The JS/TS package still uses:
  - **legacy init** via `NativeModules.BBRN.install()` and a global `globalThis.__bbnative`
  - a hand-written TS wrapper (`src/barretenberg_api/native.ts`) that frequently uses `ArrayBuffer.slice(...)` (extra copy)
  - **hand-written types** in `src/types/`, `src/serialize/`, `src/log/` that upstream has removed or replaced with codegen

---

## Why we don't use upstream's cbind codegen

Upstream bb.js exports codegen'd types and constants from `cbind/generated/`:

```ts
// Types (from api_types.ts)
export type { Bn254G1Point, Bn254G2Point, GrumpkinPoint, Secp256k1Point, Secp256r1Point, Field2 };

// Constants (from curve_constants.ts)
export { BN254_FR_MODULUS, BN254_G1_GENERATOR, GRUMPKIN_G1_GENERATOR, ... };
```

**Why we skip this:**

1. **The codegen is for msgpack RPC** — upstream's `cbind/` generates code for their shared-memory msgpack architecture. We use **direct JSI function calls**, so this codegen is irrelevant to our native bridge.

2. **These exports are only used by foundation** — we searched all `yarn-project/` packages:
   - `bb-prover`, `ivc-integration`, `pxe`, `native`, etc. only import **API classes** (`Barretenberg`, `AztecClientBackend`)
   - Only `foundation/src/curves/bn254/` uses the codegen'd Point types and constants

3. **We control our mobile foundation fork** — our `packages/mobile/aztec/foundation/` doesn't have a `curves/` folder (see `../../docs/FOUNDATION.md`). Our crypto implementations use our own hand-written `Fr`, `Point` types from bb-rn.js.

**Our architecture is self-contained:**

```
bb-rn.js (hand-written Fr, Point, MODULUS constants)
    ↓
mobile foundation (uses bb-rn.js types + async JSI API)
```

No external package depends on us exporting the codegen'd types.

---

## Strategy: bump first, Nitro later, then expand API

We will do this in three independent phases:

1. **Phase A — Version bump to 20251212 (no Nitro yet)**
2. **Phase B — Nitro Modules + Nitrogen codegen (after Phase A is stable)**
3. **Phase C — Add missing BB methods (after Phase B is stable)**

This order reduces risk:

- Phase A/B: avoid mixing "upstream API churn" with "native boundary/tooling churn" in one rollout.
- Phase C after B: adding methods to hand-written `BBRN.mm` would be throwaway work since Nitro regenerates the JSI layer.

---

## Phase A — Verify 3.0.0-devnet.20251212 XCFramework Works

**Goal:** Minimal-risk verification that the already-rebuilt native code works end-to-end.

**Key insight:** Upstream's `cbind/` codegen is for **msgpack RPC** (not applicable to our direct JSI calls). Our `src/types/`, `src/serialize/`, `src/log/` are **mobile-specific implementations** — we keep them.

### A0. Current state

- ✅ `native/Rust/Cargo.toml` already at `3.0.0-devnet.20251212`
- ✅ `native/Frameworks/BBRN.xcframework` rebuilt with Xcode 26.x VLA fix (2026-01-14)
- ⏳ Need to verify end-to-end proving works (B6 testing)

### A1. Acceptance criteria

- **Functional acceptance**:
  - End-to-end proving flow works (private kernel flow runs and returns a proof).
  - CRS init still uses bundle-first and is fast.
  - VK transform (`vkAsFieldsMegaHonk`) still works in kernel witness-generation flow.
- **Risk guardrails**:
  - Keep Rust exports stable (no Rust-side ABI changes in Phase A).
  - Keep `ios/BBRN.mm` as the boundary implementation (Nitro later in Phase B).
  - Verify `BBRN.xcframework` is built from the 20251212-pinned Rust.
- **Xcode 26.x compatibility**:
  - Xcode 26.x (AppleClang 17+) requires VLA warning suppression flags for C++ compilation.
  - Fix applied in `barretenberg/cpp/src/CMakeLists.txt` and `barretenberg/bb_rs/build.rs`.
  - See `barretenberg/cpp/BARRETENBERG_CPP_CHANGES.md` Section 7 for details.

### A2. Test plan

1. **Build check**: `pnpm -C packages/mobile/aztec/bb-rn.js build` succeeds
2. **iOS build**: Expo prebuild + Xcode build succeeds
3. **Runtime smoke test**: CRS init → prove → verify flow completes
4. **Correctness**: Proofs generated match expected outputs (if we have test vectors)

### A3. What we're NOT doing in Phase A

- ❌ Adopting upstream codegen (it's for msgpack RPC, not our JSI)
- ❌ Removing our `src/types/`, `src/serialize/`, `src/log/` (they're mobile-specific)
- ❌ Copy reduction (deferred to Phase B when Nitro handles it)
- ❌ Chonk renames (deferred to Phase B)
- ❌ Adding missing methods (deferred to Phase C)

---

## Phase B — Nitro Modules + Nitrogen codegen (after Phase A stabilizes)

Goal: replace hand-written `ios/BBRN.mm` JSI glue with **generated** Nitro scaffolding, while keeping:

- Rust C ABI (`native/Rust/include/bbrn.h`)
- Rust implementation (`native/Rust/src/lib.rs`)
- The existing XCFramework artifact flow (`native/Frameworks/BBRN.xcframework`)

### B0. Preconditions

- Phase A passes end-to-end tests.
- You're on a dev-client / prebuild workflow (not Expo Go).

### B1. Add dependencies and project structure

**Dependencies added:**

```bash
pnpm add react-native-nitro-modules
pnpm add -D nitrogen  # Note: package name is "nitrogen", not "nitro-codegen"
```

**Actual project structure (implemented):**

```
bb-rn.js/
├── nitro.json                        # Nitrogen configuration ✅
├── bb-rn.podspec                     # Updated with Nitro files ✅
├── src/
│   ├── specs/
│   │   └── BBRN.nitro.ts             # TypeScript interface (source of truth) ✅
│   ├── barretenberg_api/
│   │   └── native.ts                 # Uses NitroModules.createHybridObject() ✅
│   └── ...
├── nitrogen/
│   └── generated/                    # Auto-generated by Nitrogen ✅
│       ├── ios/
│       │   ├── BBRN-Swift-Cxx-Bridge.cpp
│       │   ├── BBRN-Swift-Cxx-Bridge.hpp
│       │   ├── BBRN-Swift-Cxx-Umbrella.hpp
│       │   ├── BBRN+autolinking.rb
│       │   ├── BBRNAutolinking.mm
│       │   └── BBRNAutolinking.swift
│       └── shared/c++/
│           ├── HybridBBRNSpec.cpp
│           └── HybridBBRNSpec.hpp
├── ios/
│   ├── BBRN.h                        # Legacy header (kept for fallback)
│   ├── BBRN.mm                       # Legacy impl (kept for fallback)
│   ├── HybridBBRN.hpp                # Nitro implementation header ✅
│   └── HybridBBRN.mm                 # Nitro implementation (calls Rust) ✅
└── native/
    └── ...                           # Existing Rust/XCFramework (unchanged)
```

**nitro.json configuration (actual):**

```json
{
  "cxxNamespace": ["bbrn"],
  "ios": {
    "iosModuleName": "BBRN"
  },
  "android": {
    "androidNamespace": ["com", "bbrn"],
    "androidCxxLibName": "BBRN"
  },
  "autolinking": {
    "BBRN": {
      "cpp": "HybridBBRN"
    }
  }
}
```

Note: `android` section is required by Nitrogen even though we're iOS-only.

### B2. Define TypeScript interface (Nitrogen source-of-truth)

**File: `src/specs/BBRN.nitro.ts`**

```ts
import { type HybridObject } from 'react-native-nitro-modules';

export interface BBRN extends HybridObject<{ ios: 'c++' }> {
  // CRS initialization
  srsInitSrs(pointsBuf: ArrayBuffer, numPoints: number, g2Point: ArrayBuffer): Promise<void>;
  srsInitGrumpkinSrs(pointsBuf: ArrayBuffer, numPoints: number): Promise<void>;

  // Proving (chonk-renamed)
  chonkProve(rawStepsMsgpack: ArrayBuffer): Promise<[ArrayBuffer, ArrayBuffer]>;
  chonkGates(ivcInputs: ArrayBuffer): number;

  // VK transform
  vkAsFieldsMegaHonk(vk: ArrayBuffer): Promise<ArrayBuffer>;

  // Crypto primitives
  pedersenCommit(inputs: ArrayBuffer, ctxIndex: number): Promise<ArrayBuffer>;
  pedersenHash(inputs: ArrayBuffer, hashIndex: number): Promise<ArrayBuffer>;
  poseidon2Hash(inputs: ArrayBuffer): Promise<ArrayBuffer>;
  poseidon2Permutation(inputs: ArrayBuffer): Promise<ArrayBuffer>;
  blake2s(input: ArrayBuffer): ArrayBuffer; // Sync for fast ops
  blake2s256(input: ArrayBuffer): ArrayBuffer;

  // ECC operations
  grumpkinMul(point: ArrayBuffer, scalar: ArrayBuffer): Promise<ArrayBuffer>;
  grumpkinAdd(point1: ArrayBuffer, point2: ArrayBuffer): Promise<ArrayBuffer>;
  bn254FrMul(a: ArrayBuffer, b: ArrayBuffer): Promise<ArrayBuffer>;
  bn254FrSqrt(input: ArrayBuffer): Promise<ArrayBuffer | null>;

  // ECDSA / Schnorr
  ecdsaSecp256k1ComputePublicKey(privateKey: ArrayBuffer): Promise<ArrayBuffer>;
  ecdsaSecp256k1VerifySignature(msg: ArrayBuffer, pubKey: ArrayBuffer, sig: ArrayBuffer): Promise<boolean>;
  schnorrComputePublicKey(privateKey: ArrayBuffer): Promise<ArrayBuffer>;
  schnorrConstructSignature(msg: ArrayBuffer, privateKey: ArrayBuffer): Promise<ArrayBuffer>;
  schnorrVerifySignature(msg: ArrayBuffer, pubKey: ArrayBuffer, sig: ArrayBuffer): Promise<boolean>;

  // AES
  aes128Encrypt(input: ArrayBuffer, iv: ArrayBuffer, key: ArrayBuffer): Promise<ArrayBuffer>;
  aes128Decrypt(input: ArrayBuffer, iv: ArrayBuffer, key: ArrayBuffer): Promise<ArrayBuffer>;
}
```

**Key type mappings (Nitro handles automatically):**

| JS Type          | C++ Type                       | Notes                                   |
| ---------------- | ------------------------------ | --------------------------------------- |
| `ArrayBuffer`    | `std::shared_ptr<ArrayBuffer>` | Zero-copy access via `data()`, `size()` |
| `Promise<T>`     | `std::shared_ptr<Promise<T>>`  | Async dispatch built-in                 |
| `number`         | `double`                       |                                         |
| `boolean`        | `bool`                         |                                         |
| `[A, B]` (tuple) | `std::tuple<A, B>`             | For multi-return values                 |

### B3. Run Nitrogen codegen

```bash
pnpm exec nitrogen  # Note: package is "nitrogen", not "nitro-codegen"
```

This generates 9 files:

- `nitrogen/generated/shared/c++/HybridBBRNSpec.hpp` — Pure C++ interface
- `nitrogen/generated/shared/c++/HybridBBRNSpec.cpp` — Implementation
- `nitrogen/generated/ios/BBRNAutolinking.{mm,swift}` — Autolinking
- `nitrogen/generated/ios/BBRN-Swift-Cxx-Bridge.{cpp,hpp}` — Swift/C++ interop
- `nitrogen/generated/ios/BBRN+autolinking.rb` — CocoaPods helper

### B4. Implement C++ HybridObject (calls Rust C ABI)

**File: `ios/HybridBBRN.hpp`**

```cpp
#pragma once
#include "HybridBBRNSpec.hpp"
#include "bbrn.h"  // Our Rust C ABI header

namespace bbrn {

class HybridBBRN : public HybridBBRNSpec {
public:
  HybridBBRN() : HybridObject(TAG) {}

  // CRS init — zero-copy ArrayBuffer access
  std::shared_ptr<Promise<void>> srsInitSrs(
    std::shared_ptr<ArrayBuffer> pointsBuf,
    double numPoints,
    std::shared_ptr<ArrayBuffer> g2Point
  ) override {
    return Promise<void>::async([=]() {
      bb_srs_init_srs(
        pointsBuf->data(),      // Direct pointer — no copy!
        pointsBuf->size(),
        static_cast<size_t>(numPoints),
        g2Point->data(),
        g2Point->size()
      );
    });
  }

  // Proving — returns tuple [proof, vk]
  std::shared_ptr<Promise<std::tuple<
    std::shared_ptr<ArrayBuffer>,
    std::shared_ptr<ArrayBuffer>
  >>> chonkProve(std::shared_ptr<ArrayBuffer> rawSteps) override {
    return Promise<...>::async([=]() {
      uint8_t* proof_ptr = nullptr;
      size_t proof_len = 0;
      uint8_t* vk_ptr = nullptr;
      size_t vk_len = 0;

      bb_acir_prove_aztec_client(
        rawSteps->data(), rawSteps->size(),
        &proof_ptr, &proof_len,
        &vk_ptr, &vk_len
      );

      // Wrap Rust-allocated buffers (with custom destructor)
      auto proof = ArrayBuffer::makeBuffer(proof_ptr, proof_len, [](void* p) {
        bb_free_buffer(static_cast<uint8_t*>(p));
      });
      auto vk = ArrayBuffer::makeBuffer(vk_ptr, vk_len, [](void* p) {
        bb_free_buffer(static_cast<uint8_t*>(p));
      });

      return std::make_tuple(proof, vk);
    });
  }

  // Sync operation (fast, no thread dispatch needed)
  std::shared_ptr<ArrayBuffer> blake2s(std::shared_ptr<ArrayBuffer> input) override {
    std::vector<uint8_t> out(32);
    bb_blake2s(input->data(), input->size(), out.data());
    return ArrayBuffer::copy(out.data(), out.size());
  }

  // ... more methods follow same pattern
};

} // namespace bbrn
```

### B5. Update TypeScript to use Nitro module

**File: `src/barretenberg_api/native.ts` (simplified)**

```ts
import { NitroModules } from 'react-native-nitro-modules';
import type { BBRN } from '../specs/BBRN.nitro';
import { Fr, Point } from '../types/index.js';

// Get the HybridObject (replaces globalThis.__bbnative)
const bbrn = NitroModules.createHybridObject<BBRN>('BBRN');

export class BarretenbergApiNative {
  async pedersenCommit(inputs: Fr[], ctxIndex: number): Promise<Point> {
    // Concatenate Fr buffers
    const inputBytes = new Uint8Array(inputs.length * 32);
    for (let i = 0; i < inputs.length; i++) {
      inputBytes.set(inputs[i].toBuffer(), i * 32);
    }

    // Pass directly — no slice() needed!
    const resultAB = await bbrn.pedersenCommit(inputBytes.buffer, ctxIndex);
    return Point.fromBuffer(Buffer.from(new Uint8Array(resultAB)));
  }

  async acirProveAztecClient(rawStepsMsgpack: Uint8Array): Promise<[Uint8Array, Uint8Array]> {
    // Direct buffer pass — Nitro handles it
    const [proofAB, vkAB] = await bbrn.chonkProve(rawStepsMsgpack.buffer);
    return [new Uint8Array(proofAB), new Uint8Array(vkAB)];
  }

  // ... more methods
}
```

### B6. Switch callers and remove legacy code

- Update `src/barretenberg_api/native.ts` (or replace it entirely) to call the Nitro module.
- Remove legacy global install path (`NativeModules.BBRN.install()`) only after sustained stability.
- Delete `ios/BBRN.mm` once migration is complete.

Acceptance:

- Legacy `install()` path is not required for normal operation.
- No `buffer.slice()` calls in hot paths.
- End-to-end proving works with new Nitro-based implementation.

### B7. Benefits summary

| Before (hand-written `BBRN.mm`)   | After (Nitro + Nitrogen)                |
| --------------------------------- | --------------------------------------- |
| ~2000 lines hand-written JSI glue | Auto-generated type-safe bridge         |
| `buffer.slice()` copies in TS     | Direct `ArrayBuffer` access (zero-copy) |
| Manual promise handling           | `Promise<T>` built-in                   |
| Manual type marshaling            | Type-safe codegen                       |
| Error-prone manual bindings       | Compile-time type checking              |

---

## Phase C — Add Missing BB Methods (after Phase B stabilizes)

Goal: Implement the 9 missing methods that upstream `foundation/crypto` and `foundation/curves` use but we don't yet expose.

**Why Phase C (after Nitro)?** Adding these to hand-written `BBRN.mm` now would be throwaway work — Phase B's Nitro codegen will regenerate the JSI layer anyway. Better to add them using the new Nitro-based workflow.

### C0. Missing Methods Inventory

| Category            | Method                             | Rust Status            | Status |
| ------------------- | ---------------------------------- | ---------------------- | ------ |
| **Secp256r1 ECDSA** | `ecdsaSecp256r1ComputePublicKey`   | ✅ Done (`lib.rs:512`) | ✅ C1  |
|                     | `ecdsaSecp256r1ConstructSignature` | ✅ Done (`lib.rs:523`) | ✅ C1  |
|                     | `ecdsaSecp256r1RecoverPublicKey`   | ✅ Done (`lib.rs:542`) | ✅ C1  |
|                     | `ecdsaSecp256r1VerifySignature`    | ✅ Done (`lib.rs:559`) | ✅ C1  |
| **BN254 G1**        | `bn254G1Mul`                       | ✅ C++ done, Rust done | ✅ C2  |
|                     | `bn254G1Add`                       | ✅ C++ done, Rust done | ✅ C2  |
|                     | `bn254G1Neg`                       | ✅ C++ done, Rust done | ✅ C2  |
|                     | `bn254G1Eq`                        | ✅ C++ done, Rust done | ✅ C2  |
|                     | `bn254G1IsOnCurve`                 | ✅ C++ done, Rust done | ✅ C2  |
|                     | `bn254G1BatchMul`                  | ✅ C++ done, Rust done | ✅ C2  |
| **BN254 G2**        | `bn254G2Mul`                       | ✅ C++ done, Rust done | ✅ C2  |
|                     | `bn254G2Add`                       | ✅ C++ done, Rust done | ✅ C2  |
|                     | `bn254G2Neg`                       | ✅ C++ done, Rust done | ✅ C2  |
|                     | `bn254G2Eq`                        | ✅ C++ done, Rust done | ✅ C2  |
| **BN254 Field**     | `bn254FqSqrt`                      | ✅ C++ done, Rust done | ✅ C2  |

**Update (2026-01-14):** ✅ All Phase C methods fully implemented and XCFramework rebuilt.

### C1. Expose Secp256r1 ECDSA ✅ COMPLETED

The Rust implementations existed but were never exposed through JSI. Now exposed:

**Files to update (using Nitro workflow):**

1. **Nitrogen interface** (`nitrogen/BBRN.nitro.ts` or similar):

   ```ts
   ecdsaSecp256r1ComputePublicKey(privateKey: ArrayBuffer): Promise<ArrayBuffer>;
   ecdsaSecp256r1ConstructSignature(message: ArrayBuffer, privateKey: ArrayBuffer): Promise<ArrayBuffer>;
   ecdsaSecp256r1RecoverPublicKey(message: ArrayBuffer, signature: ArrayBuffer): Promise<ArrayBuffer>;
   ecdsaSecp256r1VerifySignature(message: ArrayBuffer, publicKey: ArrayBuffer, signature: ArrayBuffer): Promise<boolean>;
   ```

2. **Nitro C++ impl** (calls existing Rust C ABI):
   - `bb_ecdsa_r_compute_public_key`
   - `bb_ecdsa_r_construct_signature`
   - `bb_ecdsa_r_recover_public_key_from_signature`
   - `bb_ecdsa_r_verify_signature`

3. **C header** (`bbrn.h`) — add declarations (if not already):

   ```c
   bool bb_ecdsa_r_compute_public_key(const uint8_t* private_key_ptr, size_t private_key_len, uint8_t* out);
   bool bb_ecdsa_r_construct_signature(const uint8_t* message_ptr, size_t message_len, const uint8_t* private_key_ptr, size_t private_key_len, uint8_t* out);
   bool bb_ecdsa_r_recover_public_key_from_signature(const uint8_t* message_ptr, size_t message_len, const uint8_t* signature_ptr, size_t signature_len, uint8_t* out);
   bool bb_ecdsa_r_verify_signature(const uint8_t* message_ptr, size_t message_len, const uint8_t* public_key_ptr, size_t public_key_len, const uint8_t* signature_ptr, size_t signature_len);
   ```

4. **TS wrapper** (`native.ts`):
   ```ts
   async ecdsaSecp256r1ComputePublicKey(privateKey: Uint8Array): Promise<Uint8Array>;
   async ecdsaSecp256r1ConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Promise<Uint8Array>;
   async ecdsaSecp256r1RecoverPublicKey(msg: Uint8Array, sig: Uint8Array): Promise<Uint8Array>;
   async ecdsaSecp256r1VerifySignature(msg: Uint8Array, publicKey: Uint8Array, sig: Uint8Array): Promise<boolean>;
   ```

Acceptance:

- `foundation/crypto/ecdsa` works with secp256r1 curve on mobile

### C2. BN254 G1/G2 + FqSqrt ✅ COMPLETED

**Update (2026-01-14):** Fully implemented — C++ c_bind, bb_rs Rust wrappers, XCFramework rebuilt, Nitro exposure done!

**Files modified in `aztec-packages/barretenberg/cpp/`:**

- `src/barretenberg/ecc/curves/bn254/c_bind.hpp` — Added 11 new function declarations
- `src/barretenberg/ecc/curves/bn254/c_bind.cpp` — Added implementations

**Files modified in `aztec-packages/barretenberg/bb_rs/`:**

- `build.rs` — Added allowlist for 11 new functions
- `src/barretenberg_api/bn254.rs` — Added Rust wrappers (170+ lines)

**New functions available:**

| Function                    | Description              | Bytes In → Out  |
| --------------------------- | ------------------------ | --------------- |
| `bn254_fq_sqrt`             | Base field square root   | 32 → 33 (bool+) |
| `ecc_bn254_g1__mul`         | G1 scalar multiplication | 64+32 → 64      |
| `ecc_bn254_g1__add`         | G1 point addition        | 64+64 → 64      |
| `ecc_bn254_g1__neg`         | G1 point negation        | 64 → 64         |
| `ecc_bn254_g1__eq`          | G1 equality check        | 64+64 → bool    |
| `ecc_bn254_g1__is_on_curve` | G1 curve membership      | 64 → bool       |
| `ecc_bn254_g1__batch_mul`   | G1 batch multiplication  | n×64+32 → n×64  |
| `ecc_bn254_g2__mul`         | G2 scalar multiplication | 128+32 → 128    |
| `ecc_bn254_g2__add`         | G2 point addition        | 128+128 → 128   |
| `ecc_bn254_g2__neg`         | G2 point negation        | 128 → 128       |
| `ecc_bn254_g2__eq`          | G2 equality check        | 128+128 → bool  |

**Remaining work:**

1. ✅ Rebuild XCFramework with new Rust — **DONE (2026-01-14)**
2. ✅ Add to `bbrn.h` C header — **DONE**
3. ✅ Add to `BBRN.nitro.ts` interface — **DONE**
4. ✅ Implement in `HybridBBRN.mm` — **DONE**
5. ✅ Add TS wrappers in `native.ts` — **DONE**

### C3. bn254FqSqrt — DONE (included in C2)

The base field square root (`bn254_fq_sqrt`) was added as part of C2 above.

---

## Rollback plan

**Phase A rollback:**
If Phase A fails acceptance or introduces hard-to-debug regressions:

1. **Revert bb-rn.js changes** to the pre-bump state.
2. **File issues** documenting what broke (likely type mismatches or codegen issues).
3. The workspace-wide bump (`../../UPGRADE_PLAN.md`) can continue in parallel for other packages; bb-rn.js can catch up later.

**Phase B rollback:**
Just disable the Nitro flag and fall back to legacy `ios/BBRN.mm`.

**Phase C rollback:**
Individual methods can be removed from the Nitrogen interface without affecting other functionality. If a method causes issues, just remove it from the interface and rebuild.

---

## Rollout checklist (high-signal)

Phase A:

- [x] XCFramework verified built from 20251212-pinned Rust (with Xcode 26.x VLA fix)
- [x] `pnpm build` succeeds
- [ ] iOS Expo prebuild + Xcode build succeeds _(deferred — will test during B6)_
- [ ] End-to-end proving works in the wallet app _(deferred — will test during B6)_

Phase B:

- [x] B1: Dependencies added (`react-native-nitro-modules`, `nitrogen`)
- [x] B1: `nitro.json` config created
- [x] B2: `BBRN.nitro.ts` interface defined (30+ methods)
- [x] B3: `pnpm exec nitrogen` runs successfully (generated 9 files)
- [x] B4: `HybridBBRN.hpp/mm` implemented (813 lines, calls Rust C ABI)
- [x] B5: `native.ts` updated to use `NitroModules.createHybridObject()`
- [x] B5: `bb-rn.podspec` updated with Nitro source files + headers
- [x] Copy reduction verified (no JS-side `slice()` on hot paths)
- [x] Chonk renames applied (`acirProveAztecClient` → internal `chonkProve`)
- [x] `pnpm build` succeeds (TypeScript compiles)
- [ ] B6: `pod install` in main app's ios/ folder
- [ ] B6: Xcode build succeeds (verify Nitro + XCFramework linkage)
- [ ] B6: End-to-end proving works with Nitro implementation
- [ ] B6: Legacy `ios/BBRN.mm` removed (after stability confirmed)

Phase C:

- [x] C1: Secp256r1 ECDSA exposed (4 methods — header + Nitro + C++ + TS)
- [x] C2: BN254 G1/G2 + FqSqrt — **FULLY IMPLEMENTED**
  - [x] `bn254/c_bind.hpp` — 11 new declarations
  - [x] `bn254/c_bind.cpp` — Implementations
  - [x] `bb_rs/build.rs` — Allowlist
  - [x] `bb_rs/bn254.rs` — Rust wrappers + G2Point type
  - [x] Rebuild XCFramework with new Rust — **DONE (2026-01-14)**
  - [x] Add to `bbrn.h` — 10 new C declarations
  - [x] Add to `BBRN.nitro.ts` — 10 new methods
  - [x] Implement in `HybridBBRN.mm` — ~200 lines
  - [x] Add to `native.ts` — 10 new TS wrappers
- [x] C3: bn254FqSqrt — included in C2
- [ ] foundation/crypto secp256r1 works on mobile (needs integration test)
- [ ] foundation/curves/bn254 works on mobile (needs integration test)

---

## Phase B Implementation Summary (Actual)

**Date completed:** 2026-01-14

### Files Created

| File                      | Purpose                                          |
| ------------------------- | ------------------------------------------------ |
| `nitro.json`              | Nitrogen configuration                           |
| `src/specs/BBRN.nitro.ts` | TypeScript interface (30+ methods)               |
| `ios/HybridBBRN.hpp`      | C++ header for Nitro HybridObject                |
| `ios/HybridBBRN.mm`       | C++ implementation (813 lines, calls Rust C ABI) |
| `nitrogen/generated/*`    | Auto-generated by Nitrogen (9 files)             |

### Files Modified

| File                             | Changes                                                               |
| -------------------------------- | --------------------------------------------------------------------- |
| `package.json`                   | Added `react-native-nitro-modules`, `nitrogen` deps, `codegen` script |
| `bb-rn.podspec`                  | Added Nitro source files, headers, autolinking                        |
| `src/barretenberg_api/native.ts` | Replaced legacy JSI with `NitroModules.createHybridObject()`          |

### Key Implementation Details

1. **SRS init** uses `string` path (not `ArrayBuffer`) matching actual Rust C ABI
2. **All 30+ methods** from legacy `BBRN.mm` ported to Nitro
3. **Zero-copy verified**: No `buffer.slice()` calls in hot paths
4. **Chonk renames applied**: `acirProveAztecClient` → internal `bbrn.chonkProve()`
5. **Legacy `ios/BBRN.mm` kept** for fallback during validation

### What's Left (B6)

1. Run `pod install` in main app's `ios/` folder
2. Build with Xcode (verify compilation)
3. Test on device/simulator
4. Validate end-to-end proving flow
5. After stability confirmed: remove legacy `ios/BBRN.mm`

### Commands Reference

```bash
# Regenerate Nitro specs after changing BBRN.nitro.ts
pnpm exec nitrogen

# Build TypeScript
pnpm build

# Note: After modifying podspec/generated files, run in main app:
cd ../../.. && npx expo prebuild --clean
cd ios && pod install
```

---

## Phase C Implementation Summary (Actual)

**Date completed:** 2026-01-14

### C1: Secp256r1 ECDSA (Completed)

Files modified:

| File                             | Changes                             |
| -------------------------------- | ----------------------------------- |
| `native/Rust/include/bbrn.h`     | Added 4 secp256r1 C declarations    |
| `src/specs/BBRN.nitro.ts`        | Added 4 secp256r1 methods           |
| `ios/HybridBBRN.hpp`             | Added 4 method declarations         |
| `ios/HybridBBRN.mm`              | Added ~80 lines C++ implementation  |
| `src/barretenberg_api/native.ts` | Added 4 TS wrapper methods          |
| `nitrogen/generated/*`           | Regenerated by `pnpm exec nitrogen` |

Methods added:

- `ecdsaSecp256r1ComputePublicKey(privateKey)` → `publicKey`
- `ecdsaSecp256r1ConstructSignature(message, privateKey)` → `signature`
- `ecdsaSecp256r1RecoverPublicKey(message, signature)` → `publicKey`
- `ecdsaSecp256r1VerifySignature(message, publicKey, signature)` → `boolean`

### C2/C3: BN254 G1/G2 & FqSqrt ✅ FULLY COMPLETE

**Update (2026-01-14):** All layers implemented — C++ c_bind, bb_rs Rust, XCFramework, Nitro exposure!

Files changed in `aztec-packages/`:

- `barretenberg/cpp/src/barretenberg/ecc/curves/bn254/c_bind.hpp` — 11 new declarations
- `barretenberg/cpp/src/barretenberg/ecc/curves/bn254/c_bind.cpp` — Implementations
- `barretenberg/bb_rs/build.rs` — Allowlist entries
- `barretenberg/bb_rs/src/barretenberg_api/bn254.rs` — Rust wrappers + G2Point type
- `barretenberg/cpp/BARRETENBERG_CPP_CHANGES.md` — Documentation

**bb-rn.js exposure:** ✅ **COMPLETE**

1. ✅ Rebuild XCFramework with new Rust — **DONE (2026-01-14)**
2. ✅ Add to `bbrn.h`, `BBRN.nitro.ts`, `HybridBBRN.mm`, `native.ts` — **DONE**

### Total Method Count

| Category            | Phase B | Phase C | Total  |
| ------------------- | ------- | ------- | ------ |
| SRS init            | 2       | 0       | 2      |
| Proving (chonk)     | 2       | 0       | 2      |
| VK transform        | 1       | 0       | 1      |
| Pedersen            | 4       | 0       | 4      |
| Poseidon2           | 3       | 0       | 3      |
| Blake2s             | 2       | 0       | 2      |
| AES                 | 2       | 0       | 2      |
| BN254 Fr field      | 1       | 0       | 1      |
| Grumpkin ECC        | 5       | 0       | 5      |
| ECDSA secp256k1     | 4       | 0       | 4      |
| Schnorr             | 3       | 0       | 3      |
| Secp256k1 ECC       | 3       | 0       | 3      |
| **ECDSA secp256r1** | 0       | **4**   | **4**  |
| **BN254 Fq field**  | 0       | **1**   | **1**  |
| **BN254 G1 ECC**    | 0       | **6**   | **6**  |
| **BN254 G2 ECC**    | 0       | **4**   | **4**  |
| **Total**           | **32**  | **15**  | **47** |

**Status (2026-01-14):** All C2 methods (BN254 G1/G2 + FqSqrt) are fully implemented:

- ✅ C++ c_bind
- ✅ bb_rs Rust wrappers
- ✅ XCFramework rebuilt (with Xcode 26.x VLA fix)
- ✅ Nitro exposure (bbrn.h, BBRN.nitro.ts, HybridBBRN.mm, native.ts)

**Next steps:** Integration testing with `foundation/crypto` and `foundation/curves/bn254` on mobile.
