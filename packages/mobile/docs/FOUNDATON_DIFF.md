## Mobile Foundation Fork vs Upstream

This note summarizes the intentional differences between our mobile-specific `@aztec/foundation`
fork (`packages/mobile/aztec/foundation`) and the upstream Aztec package. Only the subpaths below
diverge; every other folder is kept identical to upstream to simplify upgrades.

| Subpath     | Upstream behaviour                                                                                                                                                                                                                  | Mobile fork changes                                                                                                                                                                                                                                                                                                                                                                  | Why it exists                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crypto/*`  | Uses the WASM-based `@aztec/bb.js` bindings (via `BarretenbergSync`) and Node-friendly crypto helpers. The `BarretenbergSync` API methods (e.g., `api.aesEncrypt()`) are **synchronous** even though the wrapper methods are async. | Each cryptographic primitive now calls into the `BarretenbergNative` JSI bridge that ships with `@aztec/bb-rn.js` instead of loading WASM bundles. All `BarretenbergNative` methods are **async** (required by JSI bridge). The helpers avoid Node-only globals (`process`, `crypto`, `worker_threads`) and rely on React Native safe randomness (`react-native-get-random-values`). | The React Native runtime cannot load the upstream WASM bundle, and Node globals are not available. **Critical:** The upstream uses synchronous `BarretenbergSync` API calls (e.g., `api.aesEncrypt()`), but JSI bridge methods must be async in RN. This forces us to fork `crypto/*` to await the async native calls. If upstream used async Barretenberg APIs, we could simply fork `bb.js` to wire into JSI without touching foundation. |
| `fields/*`  | Square root, pairing helpers and other heavy routines call into the WASM runtime through `BarretenbergSync`. The underlying API methods are **synchronous**.                                                                        | All field helpers that previously called the WASM API now delegate to the same `BarretenbergNative` JSI bindings used by `crypto`. All calls are now **async** to match JSI requirements. This keeps the public API identical (`Fr`, `Fq`, curve points, etc.) but swaps the underlying implementation so it executes inside the native Barretenberg instance shipped with the app.  | Field arithmetic is used by higher-level client code (PXE, SDK) at runtime, so it must remain operational on-device without a WASM runtime. Re-using the native bridge avoids duplicating math code in JavaScript. **Same sync→async issue as crypto:** if upstream Barretenberg APIs were async, we wouldn't need to fork fields.                                                                                                          |
| `log/*`     | Upstream exports the full Pino logger plus helpers that assume a Node environment (`pretty-format`, streams, `process.stdout`, etc.).                                                                                               | `pino-logger.ts` is replaced with a minimal console-based logger (`SimpleLogger`) that tracks levels and formats messages with timestamps. `createLogger()` now returns this shim, which is safe to call from RN without accessing Node streams.                                                                                                                                     | Pino pulls in transitive dependencies that rely on native Node modules and fail to run under Hermes. The simple logger keeps the same API surface so call sites do not change, while stripping out everything that is incompatible with mobile.                                                                                                                                                                                             |
| `testing/*` | Provides Jest utilities such as custom snapshot serializers built on top of `pretty-format` and Node’s `util.inspect`.                                                                                                              | Snapshot helpers are stubbed out (the serializer code is commented) and formatting helpers are implemented in plain JS. This prevents Metro from bundling `pretty-format` and `util`, both of which depend on Node polyfills that we want to avoid in the production build.                                                                                                          | Our mobile bundles do not ship Jest, but these helpers were still imported transitively and caused bundler errors. Stubbing them keeps the public surface area but removes the Node dependencies.                                                                                                                                                                                                                                           |

### Additional notes

- `README.md` inside the fork documents the rationale and the build/test story for the native crypto
  pipeline.
- Package exports (`package.json#exports`) remain identical to upstream. Consumers still import from
  `@aztec/foundation/...` – the differences only live in the four directories above.
- Because the modified files are confined to known subpaths, future upstream upgrades only require
  reviewing the folders listed in the table, not the entire package.
- One of the reasons why we can't have subpath-based module resolution in metro is because other
  subpaths internally import crypto/fields in relative path.
- A few problematic/unused deps are uninstalled, e.g. pino, pino-pretty, pretty-format, and
  colorette.

### Why crypto/_ and fields/_ forks are necessary

The `crypto/*` and `fields/*` forks exist primarily due to a **sync vs async API mismatch**:

**Upstream (WASM):**

```typescript
// Wrapper method is async, but internal API call is SYNC
public async encryptBufferCBC(data: Uint8Array, iv: Uint8Array, key: Uint8Array) {
  await BarretenbergSync.initSingleton({ wasmPath: process.env.BB_WASM_PATH });
  const api = BarretenbergSync.getSingleton();
  const response = api.aesEncrypt({ plaintext, iv, key, length }); // ← SYNC call
  return Buffer.from(response.ciphertext);
}
```

**Mobile fork (JSI):**

```typescript
// All JSI bridge methods MUST be async in React Native
public async encryptBufferCBC(data: Uint8Array, iv: Uint8Array, key: Uint8Array) {
  const api = await BarretenbergNative.initSingleton();
  return Buffer.from(await api.aesEncryptBufferCbc(input, iv, key, input.length)); // ← ASYNC call
}
```

**Impact:** If upstream's `BarretenbergSync` API methods (like `aesEncrypt()`, `pedersenHash()`,
etc.) were async instead of sync, we could avoid forking `crypto/*` and `fields/*` entirely. We
would only need to fork `bb.js` to wire `BarretenbergSync` into the JSI bridge, and all foundation
code would work unchanged since the wrapper methods are already async.

This document can be shared with the upstream Foundation maintainers so they understand exactly how
and why the mobile fork diverges.
