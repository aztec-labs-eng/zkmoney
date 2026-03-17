# Foundation

Mobile fork of `@aztec/foundation` adapted for React Native.

Upstream source: `aztec-packages/yarn-project/foundation`
Last synced: v4.0.0-devnet.2-patch.1

---

## Overview

This fork modifies the `crypto/*`, `curves/bn254/*`, `log/*`, `testing/*`, and adds `proving-progress/*`
to work in React Native.

We aim to keep **runtime** modules outside those areas identical to upstream. Some **test files** may
diverge (or be stubbed) to avoid Node-only dependencies and RN bundler issues.

---

## Changes from Upstream

| Subpath              | Upstream                                            | Mobile Fork                                                   | Why                                                           |
| -------------------- | --------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------- |
| `crypto/*`           | Uses `BarretenbergSync` (WASM), sync API calls      | Uses `BarretenbergApiNative` (JSI), async API calls           | WASM unavailable in RN; JSI requires async                    |
| `crypto/random`      | Uses `@aztec/bb.js` `randomBytes` + singleton       | Mostly same; singleton updated to accept logger bindings      | Mobile logger differs; avoid Node logger assumptions          |
| `crypto/sync`        | `BarretenbergSync` wrappers                         | **Deleted** - not usable in RN                                | Node-only WASM sync module                                    |
| `curves/bn254/field` | Uses `BarretenbergSync` for field sqrt              | Uses `BarretenbergApiNative`, async calls                     | Same as crypto - sync to async change                         |
| `curves/bn254/point` | Uses `BarretenbergSync` + `BN254_G*_GENERATOR`      | Uses `BarretenbergApiNative` + hardcoded generators           | bb-rn.js doesn't export generated curve constants             |
| `log/*`              | Pino logger with Node.js streams                    | Simple console-based logger                                   | Pino depends on Node.js modules unavailable in RN             |
| `log/gcloud-*`       | Google Cloud pino config                            | Stubbed (empty export)                                        | pino not available on mobile                                  |
| `log/libp2p_logger`  | Uses `pino.child()`                                 | Rewritten to use mobile SimpleLogger                          | No pino on mobile                                             |
| `testing/*`          | Jest utilities with `pretty-format`, `util.inspect` | Stubbed out                                                   | Prevents bundler errors from Node dependencies                |
| `proving-progress/*` | Does not exist upstream                             | Mobile-only `EventEmitter`-based proving stage tracker (+ reset) | UI progress feedback + cleanup on errors                    |

---

## Why crypto/* and curves/* Forks Are Necessary

The forks exist due to a **sync vs async API mismatch**:

**Upstream (WASM):**

```typescript
// Wrapper method is async, but internal API call is SYNC
public async encryptBufferCBC(data: Uint8Array, iv: Uint8Array, key: Uint8Array) {
  await BarretenbergSync.initSingleton()
  const api = BarretenbergSync.getSingleton()
  const response = api.aesEncrypt({ plaintext, iv, key, length }) // SYNC call
  return Buffer.from(response.ciphertext)
}
```

**Mobile fork (JSI):**

```typescript
// All JSI bridge methods MUST be async in React Native
public async encryptBufferCBC(data: Uint8Array, iv: Uint8Array, key: Uint8Array) {
  const api = await BarretenbergNative.initSingleton()
  return Buffer.from(await api.aesEncryptBufferCbc(input, iv, key, input.length)) // ASYNC call
}
```

---

## Modified Files

### crypto/

- `aes128/index.ts` - Uses `BarretenbergApiNative.aesEncryptBufferCbc()`
- `pedersen/index.ts` - Re-exports from `pedersen.bb-rn.ts`
- `pedersen/pedersen.bb-rn.ts` - Native pedersen implementation
- `poseidon/index.ts` - Uses `BarretenbergApiNative.poseidon2Hash()`
- `schnorr/index.ts` - Uses `BarretenbergApiNative.schnorrConstructSignature()`
- `grumpkin/index.ts` - Uses `BarretenbergApiNative.eccGrumpkinMul()`
- `ecdsa/index.ts` - Uses `BarretenbergApiNative.ecdsaConstructSignature()`
- `secp256k1/index.ts` - Uses `BarretenbergApiNative.eccSecp256k1Mul()`
- `keys/index.ts` - Uses `BarretenbergApiNative.acirVkAsFieldsMegaHonk()`
- `random/index.ts` - Kept from upstream (uses `@aztec/bb.js` randomBytes)
- `random/randomness_singleton.ts` - Updated to accept `LoggerBindings` for mobile logging

### curves/bn254/

- `field.ts` - `Fr.sqrt()` and `Fq.sqrt()` use async `BarretenbergApiNative`
- `point.ts` - `Bn254G1Point` / `Bn254G2Point` use `BarretenbergApiNative` with hardcoded generators

### log/

- `pino-logger.ts` - Replaced with `SimpleLogger` using `console.log`
- `index.ts` - Re-exports mobile pino-logger
- `gcloud-logger-config.ts` - Stubbed (empty)
- `libp2p_logger.ts` - Rewritten without pino `.child()`

### testing/

- `snapshot_serializer.ts` - Stubbed out

### proving-progress/ (mobile-only)

- `index.ts` - `ProvingProgressEmitter` singleton for proving UI feedback:
  - `emitStageStart(stage)`
  - `emitStageComplete(stage)`
  - `emitReset()` (dismiss UI on errors/cancellation)

---

## Dependencies

Removed Node.js-specific dependencies:

- `pino`
- `pino-pretty`
- `colorette`

Added upstream deps:

- `@noble/hashes` (for `crypto/bls`)
- `@scure/bip39` (for `crypto/bls`)

---

## Upgrade Procedure

1. Rename `foundation/src` to `foundation/_src`
2. Copy upstream `foundation/src` into `foundation/`
3. Delete `crypto/sync/` (Node-only WASM module)
4. Copy mobile overrides from `_src/` for: crypto (9 files), field.ts, log (2 files), testing (1 file)
5. Keep upstream `crypto/random/` as-is (works via bb-rn.js)
6. Recreate `proving-progress/index.ts` (mobile-only, not in upstream)
7. Rewrite `curves/bn254/point.ts` for `BarretenbergApiNative`
8. Stub `log/gcloud-logger-config.ts` and rewrite `log/libp2p_logger.ts`
9. Update `package.json`: add new upstream deps, remove `crypto/sync` export
10. Exclude test files in `tsconfig.json`
11. Run `pnpm build` and fix compilation errors
12. Delete `_src/`

---

## Usage

The public API remains identical to upstream:

```typescript
import { Fr, Fq } from "@aztec/foundation/curves/bn254"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { createLogger } from "@aztec/foundation/log"

const hash = await poseidon2Hash([Fr.ONE, Fr.ZERO])
const logger = createLogger("my-module")
```

The differences are internal implementation details.
