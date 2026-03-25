# Foundation

Mobile fork of `@aztec/foundation` adapted for React Native.

Upstream source: `aztec-packages/yarn-project/foundation`
Last synced: v4.1.0-rc.4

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
| `crypto/*`           | Uses `Barretenberg` (async since v4.1.0)            | Uses `BarretenbergApiNative` (JSI), async API calls           | Different async singleton pattern; JSI-specific API surface   |
| `crypto/random`      | Uses `@aztec/bb.js` `randomBytes` + singleton       | Mostly same; singleton updated to accept logger bindings      | Mobile logger differs; avoid Node logger assumptions          |
| `crypto/sync`        | `BarretenbergSync` wrappers                         | **Deleted** - not usable in RN                                | Node-only WASM sync module                                    |
| `curves/bn254/field` | Uses `BarretenbergSync` for field sqrt              | Uses `BarretenbergApiNative`, async calls                     | Same as crypto - sync to async change                         |
| `curves/bn254/point` | Uses `BarretenbergSync` + `BN254_G*_GENERATOR`      | Uses `BarretenbergApiNative` + hardcoded generators           | bb-rn.js doesn't export generated curve constants             |
| `log/*`              | Pino logger with Node.js streams                    | Simple console-based logger                                   | Pino depends on Node.js modules unavailable in RN             |
| `log/gcloud-*`       | Google Cloud pino config                            | Stubbed (empty export)                                        | pino not available on mobile                                  |
| `log/libp2p_logger`  | Uses `pino.child()`                                 | Rewritten to use mobile SimpleLogger                          | No pino on mobile                                             |
| `testing/*`          | Jest utilities with `pretty-format`, `util.inspect` | Stubbed out                                                   | Prevents bundler errors from Node dependencies                |
| `proving-progress/*` | Does not exist upstream                             | **DEPRECATED here** — canonical copy moved to `packages/pxe/src/proving-progress/`. Foundation copy remains but should NOT be imported by UI. | UI should import from `@aztec/pxe/proving-progress` instead |
| `bigint-buffer/*`    | Assumes `Buffer` from `buf.toString('hex')`         | Wraps input with `Buffer.from(buf)` before hex conversion     | Hermes/RN `subarray` returns `Uint8Array`, not `Buffer`       |

---

## Why crypto/* and curves/* Forks Are Necessary

As of v4.1.0, upstream switched from `BarretenbergSync` (sync WASM) to `Barretenberg` (async WASM).
Both upstream and mobile are now fully async, but the forks remain necessary because:

1. **Different singleton pattern**: Upstream uses `Barretenberg.initSingleton()` / `Barretenberg.getSingleton()`,
   mobile uses `BarretenbergNative.initSingleton()` which returns the API directly.
2. **Different API surface**: Upstream calls `api.poseidon2Hash({ inputs })` (object arg),
   mobile calls `api.poseidon2Hash(inputs)` (direct arg). Return types differ too
   (upstream returns `{ hash }` objects, mobile returns raw buffers).
3. **JSI bridge**: `BarretenbergApiNative` is a JSI bridge to native Rust, not WASM.

**Upstream (async WASM, v4.1.0+):**

```typescript
public async poseidon2Hash(input: Fieldable[]): Promise<Fr> {
  await Barretenberg.initSingleton()
  const api = Barretenberg.getSingleton()
  const response = await api.poseidon2Hash({ inputs }) // object arg, returns { hash }
  return Fr.fromBuffer(response.hash)
}
```

**Mobile fork (JSI):**

```typescript
public async poseidon2Hash(input: Fieldable[]): Promise<Fr> {
  const api = await BarretenbergNative.initSingleton() // returns API directly
  const result = await api.poseidon2Hash(inputFields)  // direct arg, returns buffer
  return Fr.fromBuffer(Buffer.from(result.toBuffer()))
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

### bigint-buffer/

- `index.ts` - `toBigIntBE()` and `toBigIntLE()` wrap input with `Buffer.from(buf)` before
  calling `toString('hex')`. On Hermes, `Buffer.subarray()` can return a raw `Uint8Array` whose
  `toString('hex')` produces `[object Uint8Array]` instead of hex, causing `BigInt()` to throw
  `can't convert string to bigint`. This fix ensures PXE block stream sync works on mobile.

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
3. Delete `src/crypto/sync/` (Node-only WASM module, not usable in RN)
4. Copy mobile overrides from `_src/` for these files:
   - `crypto/aes128/index.ts`
   - `crypto/pedersen/` (entire directory — has bb-rn.js impl)
   - `crypto/poseidon/index.ts`
   - `crypto/schnorr/index.ts`
   - `crypto/grumpkin/index.ts`
   - `crypto/ecdsa/index.ts`
   - `crypto/secp256k1/index.ts`
   - `crypto/keys/index.ts`
   - `curves/bn254/field.ts`
   - `curves/bn254/point.ts`
   - `log/pino-logger.ts`
   - `log/gcloud-logger-config.ts`
   - `log/libp2p_logger.ts`
   - `testing/snapshot_serializer.ts`
5. Keep upstream `crypto/random/` as-is (works via bb-rn.js bridge)
6. `proving-progress/index.ts` — **no longer needed in foundation**. The canonical singleton
   is in `packages/pxe/src/proving-progress/`. The foundation copy can be kept for backward
   compat but UI must import from `@aztec/pxe/proving-progress`.
   - Copy back `bigint-buffer/index.ts` — `toBigIntBE`/`toBigIntLE` need `Buffer.from(buf)` wrap
     to handle Hermes `Uint8Array` from `subarray()`
7. Update `package.json`: add any new upstream subpath exports (e.g. `./iterator`),
   keep `./proving-progress`, skip `./crypto/sync` and `./log/server`
8. Run `pnpm build` and fix compilation errors
9. Delete `_src/`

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
