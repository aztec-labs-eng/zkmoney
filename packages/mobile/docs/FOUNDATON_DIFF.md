## Mobile Foundation Fork vs Upstream

This note summarizes the intentional differences between our mobile-specific `@aztec/foundation`
fork (`packages/mobile/aztec/foundation`) and the upstream Aztec package. Only the subpaths below
diverge; every other folder is kept identical to upstream to simplify upgrades.

| Subpath     | Upstream behaviour                                                                                                                    | Mobile fork changes                                                                                                                                                                                                                                                                                                          | Why it exists                                                                                                                                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crypto/*`  | Uses the WASM-based `@aztec/bb.js` bindings (via `BarretenbergSync`) and Node-friendly crypto helpers.                                | Each cryptographic primitive now calls into the `BarretenbergNative` JSI bridge that ships with `@aztec/bb-rn.js` instead of loading WASM bundles. The helpers avoid Node-only globals (`process`, `crypto`, `worker_threads`) and rely on React Native safe randomness (`react-native-get-random-values`).                  | The React Native runtime cannot load the upstream WASM bundle, and Node globals are not available. Wiring crypto through the native JSI layer keeps feature parity while staying compatible with Hermes.                                        |
| `fields/*`  | Square root, pairing helpers and other heavy routines call into the WASM runtime through `BarretenbergSync`.                          | All field helpers that previously called the WASM API now delegate to the same `BarretenbergNative` JSI bindings used by `crypto`. This keeps the public API identical (`Fr`, `Fq`, curve points, etc.) but swaps the underlying implementation so it executes inside the native Barretenberg instance shipped with the app. | Field arithmetic is used by higher-level client code (PXE, SDK) at runtime, so it must remain operational on-device without a WASM runtime. Re-using the native bridge avoids duplicating math code in JavaScript.                              |
| `log/*`     | Upstream exports the full Pino logger plus helpers that assume a Node environment (`pretty-format`, streams, `process.stdout`, etc.). | `pino-logger.ts` is replaced with a minimal console-based logger (`SimpleLogger`) that tracks levels and formats messages with timestamps. `createLogger()` now returns this shim, which is safe to call from RN without accessing Node streams.                                                                             | Pino pulls in transitive dependencies that rely on native Node modules and fail to run under Hermes. The simple logger keeps the same API surface so call sites do not change, while stripping out everything that is incompatible with mobile. |
| `testing/*` | Provides Jest utilities such as custom snapshot serializers built on top of `pretty-format` and Node’s `util.inspect`.                | Snapshot helpers are stubbed out (the serializer code is commented) and formatting helpers are implemented in plain JS. This prevents Metro from bundling `pretty-format` and `util`, both of which depend on Node polyfills that we want to avoid in the production build.                                                  | Our mobile bundles do not ship Jest, but these helpers were still imported transitively and caused bundler errors. Stubbing them keeps the public surface area but removes the Node dependencies.                                               |

### Additional notes

- `README.md` inside the fork documents the rationale and the build/test story for the native crypto
  pipeline.
- Package exports (`package.json#exports`) remain identical to upstream. Consumers still import from
  `@aztec/foundation/...` – the differences only live in the four directories above.
- Because the modified files are confined to known subpaths, future upstream upgrades only require
  reviewing the folders listed in the table, not the entire package.
- one of the reasons why we can't have subpath-based module resolution in metro is because other
  subpaths internally import crypto/fields in relative path.
- a few problematic/unused deps are uninstalled, e.g. pino, pino-pretty, pretty-format, and
  colorette.

This document can be shared with the upstream Foundation maintainers so they understand exactly how
and why the mobile fork diverges.
