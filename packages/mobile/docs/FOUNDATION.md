# Foundation

Mobile fork of `@aztec/foundation` adapted for React Native.

---

## Overview

This fork modifies the `crypto/*`, `fields/*`, `log/*`, and `testing/*` subpaths to work in React
Native. All other folders are kept identical to upstream to simplify upgrades.

---

## Changes from Upstream

| Subpath       | Upstream                                            | Mobile Fork                                                   | Why                                                           |
| ------------- | --------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------- |
| `crypto/*`    | Uses `BarretenbergSync` (WASM), sync API calls      | Uses `BarretenbergApiNative` (JSI), async API calls           | WASM unavailable in RN; JSI requires async                    |
| `fields/*`    | Uses `BarretenbergSync` for field arithmetic        | Uses `BarretenbergApiNative`, async calls                     | Same as crypto - sync→async change                            |
| `log/*`       | Pino logger with Node.js streams                    | Simple console-based logger                                   | Pino depends on Node.js modules unavailable in RN             |
| `testing/*`   | Jest utilities with `pretty-format`, `util.inspect` | Stubbed out                                                   | Prevents bundler errors from Node dependencies                |

---

## Why crypto/* and fields/* Forks Are Necessary

The forks exist due to a **sync vs async API mismatch**:

**Upstream (WASM):**

```typescript
// Wrapper method is async, but internal API call is SYNC
public async encryptBufferCBC(data: Uint8Array, iv: Uint8Array, key: Uint8Array) {
  await BarretenbergSync.initSingleton()
  const api = BarretenbergSync.getSingleton()
  const response = api.aesEncrypt({ plaintext, iv, key, length }) // ← SYNC call
  return Buffer.from(response.ciphertext)
}
```

**Mobile fork (JSI):**

```typescript
// All JSI bridge methods MUST be async in React Native
public async encryptBufferCBC(data: Uint8Array, iv: Uint8Array, key: Uint8Array) {
  const api = await BarretenbergNative.initSingleton()
  return Buffer.from(await api.aesEncryptBufferCbc(input, iv, key, input.length)) // ← ASYNC call
}
```

**Impact:** If upstream's `BarretenbergSync` API methods were async instead of sync, we could avoid
forking `crypto/*` and `fields/*` entirely. We would only need to fork `bb.js` to wire into the JSI
bridge, and all foundation code would work unchanged.

---

## Modified Files

### crypto/

- `aes128/index.ts` - Uses `BarretenbergApiNative.aesEncryptBufferCbc()`
- `pedersen/index.ts` - Uses `BarretenbergApiNative.pedersenHash()`
- `poseidon/index.ts` - Uses `BarretenbergApiNative.poseidon2Hash()`
- `schnorr/index.ts` - Uses `BarretenbergApiNative.schnorrConstructSignature()`
- `grumpkin/index.ts` - Uses `BarretenbergApiNative.eccGrumpkinMul()`
- `random/index.ts` - Uses `react-native-get-random-values` instead of Node crypto
- `bb-client.ts` - Exports `BarretenbergNative` singleton

### fields/

- `fr.ts` - Square root uses `BarretenbergApiNative.bn254FrSqrt()`

### log/

- `pino-logger.ts` - Replaced with `SimpleLogger` using `console.log`

### testing/

- Snapshot serializers stubbed out

---

## Dependencies

Removed Node.js-specific dependencies:

- `pino`
- `pino-pretty`
- `pretty-format`
- `colorette`

Added React Native dependencies:

- `react-native-get-random-values` - For secure random number generation

---

## Usage

The public API remains identical to upstream:

```typescript
import { Fr, Fq } from "@aztec/foundation/fields"
import { pedersenHash, poseidon2Hash } from "@aztec/foundation/crypto"
import { createLogger } from "@aztec/foundation/log"

const hash = await pedersenHash([Fr.ONE, Fr.ZERO])
const logger = createLogger("my-module")
```

The differences are internal implementation details.

