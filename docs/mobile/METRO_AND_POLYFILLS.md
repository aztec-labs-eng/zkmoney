---
title: Metro Configuration & Polyfills
---
# Metro Configuration & Polyfills

This document explains the Metro bundler configuration, custom resolvers, and polyfills required to
run Aztec packages on React Native.

## Why This Complexity?

Two factors make our Metro setup non-trivial:

1. **Nested pnpm workspace monorepo**: `packages/mobile/` is a separate pnpm workspace within the
   main Obsidion wallet monorepo, requiring careful resolution of dependencies across workspaces.

2. **Aztec package incompatibilities**: Many Aztec packages use Node.js APIs, WASM, or patterns
   incompatible with React Native (synchronous imports, `fs`, `crypto`, subpath imports, etc.).

---

## Configuration Files Overview

```
wallet-mobile/
├── metro.config.js          # Main Metro configuration
├── metroResolvers/
│   └── index.js             # Custom resolver for special cases
├── mocks/                   # Mock implementations for Node.js modules + problem packages
│   ├── fs-mock.js
│   ├── net-mock.js
│   ├── crypto-mock.js
│   ├── node-util-mock.js
│   ├── util-types-mock.js
│   ├── async_hooks-mocks.js
│   ├── child_process-empty.js
│   ├── module-mock.js
│   ├── stream-mock.js
│   ├── url-mock.js
│   ├── worker_threads-mock.js
│   ├── bb-prover-mock.js
│   ├── crate-crypto-node-eth-kzg-mock.js
│   ├── hpke-core-mobile.js
│   ├── oxide-tee-attestation-mock.js
│   └── svelte-store-mock.js
└── src/
    └── polyfills.ts         # Runtime global polyfills
```

---

## metro.config.js

The main Metro configuration handles several concerns:

### 1. Resolver Aliases

```javascript
config.resolver.alias = {
  // Fix ethers v6 compatibility
  "ethers/utils": "ethers",

  // Force single react/react-native instance
  "react": path.resolve(__dirname, "node_modules/react"),
  "react-native": path.resolve(__dirname, "node_modules/react-native"),

  // Redirect to mobile wrapper packages
  "@obsidion/front-core": path.resolve(__dirname, "../obsidion/front-core-mobile/src/index.ts"),
  "@obsidion/sdk": path.resolve(__dirname, "../obsidion/sdk-mobile/src/index.ts"),

  // Point -impl packages to source (not dist)
  "@obsidion/contracts": path.resolve(__dirname, "../../contracts/src/index.ts"),
  "@obsidion/front-core-impl": path.resolve(__dirname, "../../front-core/src/index.ts"),
  "@obsidion/sdk-impl": path.resolve(__dirname, "../../sdk/src/index.ts"),
  "@obsidion/l1-bridge-impl": path.resolve(__dirname, "../../l1-bridge/src/index.ts"),

  // @obsidion/core leaf-package subpaths -> source (no mobile fork; just bypass dist/)
  "@obsidion/core/types": path.resolve(__dirname, "../../core/src/types/index.ts"),
  "@obsidion/core/constants": path.resolve(__dirname, "../../core/src/constants/index.ts"),
}
```

**Why?**

- `ethers/utils`: ethers v6 changed its export structure
- `react`/`react-native`: Prevents duplicate React instances from different node_modules
- `@obsidion/front-core`, `@obsidion/sdk`: Routes to mobile-specific wrapper packages that use our Aztec forks
- `@obsidion/contracts`, `@obsidion/*-impl`: Source-aliased to bypass `dist/` resolution; ensures Metro reads TS source, not compiled output, so live edits in the root workspace flow through to mobile bundles
- `@obsidion/core/types`, `@obsidion/core/constants`: Source-aliased the same way. The leaf core package has no mobile-specific fork (no native runtime, types and pure constants only), so we don't override at the package level — but we do need to bypass the `package.json` exports map that would otherwise route the subpaths through `dist/`. The custom resolver in `metroResolvers/index.js` mirrors these entries and runs first; the alias here is a safety net.

### 2. Node.js Polyfills (extraNodeModules)

```javascript
config.resolver.extraNodeModules = {
  // Browser-compatible polyfills
  "assert": require.resolve("assert"),
  "buffer": require.resolve("buffer"),
  "process": require.resolve("process/browser"),
  "path": require.resolve("path-browserify"),
  "tty": require.resolve("tty-browserify"),
  "os": require.resolve("os-browserify/browser"),

  // Custom mocks for RN (representative; see metro.config.js for the complete map)
  "fs": require.resolve("./mocks/fs-mock.js"),
  "node:fs": require.resolve("./mocks/fs-mock.js"),
  "net": require.resolve("./mocks/net-mock.js"),
  "crypto": require.resolve("./mocks/crypto-mock.js"),
  "util": require.resolve("./mocks/node-util-mock.js"),
  "util/types": require.resolve("./mocks/util-types-mock.js"),
  "node:util": require.resolve("./mocks/node-util-mock.js"),
  "child_process": require.resolve("./mocks/child_process-empty.js"),
  "node:child_process": require.resolve("./mocks/child_process-empty.js"),
  "stream": require.resolve("./mocks/stream-mock.js"),
  "worker_threads": require.resolve("./mocks/worker_threads-mock.js"),
  "url": require.resolve("./mocks/url-mock.js"),
  "node:url": require.resolve("./mocks/url-mock.js"),
  "node:path": require.resolve("path-browserify"),
  "@aztec/bb-prover/client": require.resolve("./mocks/bb-prover-mock.js"),
  "@aztec/bb-prover/client/lazy": require.resolve("./mocks/bb-prover-mock.js"),
  "async_hooks": require.resolve("./mocks/async_hooks-mocks.js"),
  "module": require.resolve("./mocks/module-mock.js"),
}
```

**Why?**

- Aztec packages import Node.js modules that don't exist in React Native
- Some need actual polyfills (`buffer`, `process`), others just need empty mocks (`fs`, `net`)

### 3. Block List

```javascript
config.resolver.blockList = exclusionList([
  // Irrelevant workspace packages
  "../../backend",

  // Block node_modules and dist in linked packages (prevents wrong @aztec/* resolution
  // and prevents Metro from picking up compiled output when source is aliased above)
  "../../front-core/node_modules",
  "../../front-core/dist",
  "../../sdk/node_modules/@aztec",
  "../../sdk/dist",
  "../../contracts/node_modules",
  "../../contracts/dist",
  "../../core/node_modules",
  "../../core/dist",

  // Block node_modules in wrapper packages
  "../obsidion/front-core-mobile/node_modules",
  "../obsidion/sdk-mobile/node_modules",

  // Block node_modules in mobile forks (Metro should use 'dest' folders only)
  "../aztec/foundation/node_modules",
  // ...etc

  // Block test files and helpers - vitest-only, must not land in the RN bundle
  /.*\.test\.tsx?$/,
  /.*\/__test-helpers__\/.*/,
])
```

**Why?**

- Prevents Metro from bundling irrelevant packages (`backend/`)
- Prevents wrong `@aztec/*` versions from leaking in via nested `node_modules`
- Forces Metro to use the source files we aliased above instead of falling through to compiled `dist/`
- Keeps Vitest-only `.test.ts(x)` / `__test-helpers__` paths out of the RN bundle

### 4. Watch Folders

```javascript
config.watchFolders = [
  // Mobile workspace fork packages (source files)
  path.resolve(__dirname, "../aztec/foundation"),
  path.resolve(__dirname, "../aztec/bb-rn.js"),
  path.resolve(__dirname, "../noir/acvm_rn_js"),
  path.resolve(__dirname, "../noir/noirc_abi_rn"),

  // Mobile wrapper / standalone packages
  path.resolve(__dirname, "../obsidion/front-core-mobile"),
  path.resolve(__dirname, "../obsidion/sdk-mobile"),
  path.resolve(__dirname, "../obsidion/l1-bridge-mobile"),
  path.resolve(__dirname, "../../proving-progress"),
  path.resolve(__dirname, "../obsidion/aztec-react-native-prover"),
  path.resolve(__dirname, "../obsidion/aztec-react-native-simulator"),
  path.resolve(__dirname, "../obsidion/aztec-sqlite-store"),
  path.resolve(__dirname, "../obsidion/react-native-keys"),

  // Main workspace packages (for front-core, sdk, contracts, core, l1-bridge)
  path.resolve(__dirname, "../../front-core"),
  path.resolve(__dirname, "../../contracts"),
  path.resolve(__dirname, "../../core"),
  path.resolve(__dirname, "../../sdk"),
  path.resolve(__dirname, "../../l1-bridge"),

  // Parent node_modules + pnpm stores (for SHA-1 computation)
  path.resolve(__dirname, "../node_modules"),
  path.resolve(__dirname, "../node_modules/.pnpm"),
  path.resolve(__dirname, "../../../node_modules/.pnpm"),

  // Vendored oxide tree (the @oxide/* resolver maps subpaths into its dest/)
  path.resolve(__dirname, "../../../vendor/oxide/yarn-project"),
]
```

**Why?**

- Metro needs to watch symlinked directories for hot reload
- The mobile fork packages (`aztec/*`, `noir/*`), the wrapper/standalone packages
  (`front-core-mobile`, `sdk-mobile`, `l1-bridge-mobile`, `aztec-react-native-prover`,
  `aztec-react-native-simulator`, `aztec-sqlite-store`, `react-native-keys`) and
  `proving-progress` are all watched as sources
- pnpm stores must be watched for proper SHA-1 hash computation of symlinked packages
- The vendored `vendor/oxide/yarn-project` tree is watched so Metro can compute SHA-1
  for the `dest/` files the `@oxide/*` custom resolver maps to (see below)

### 5. Package Exports Support

```javascript
config.resolver.unstable_enablePackageExports = true
config.resolver.unstable_conditionNames = ["react-native", "browser", "require"]
```

**Why?**

- Enables resolution of modern `package.json` exports fields
- Prioritizes React Native and browser conditions over Node.js

---

## metroResolvers/index.js

The custom resolver handles cases that `extraNodeModules` can't:

### Priority Order

1. **React Native core modules** → Pass to default resolver (never intercept)
2. **@aztec/accounts stub artifacts** → `SimulatedSchnorrAccount` / `SimulatedEcdsaAccount` /
   `StubSchnorrAccount` / `StubEcdsaAccount` JSON resolved directly from the root `.pnpm` store
3. **@reown/\* packages** → Forced to pre-built CommonJS (`lib/commonjs/`) instead of raw
   TypeScript source, to avoid a Babel ESM→CJS getter-only `default` assignment crash
4. **@obsidion packages and subpaths** → Redirect to mobile wrapper packages or root-workspace source. The exact-match table in `obsidionPackages` covers `@obsidion/front-core`, `@obsidion/sdk`, `@obsidion/contracts`, `@obsidion/front-core-impl`, `@obsidion/sdk-impl`, `@obsidion/l1-bridge-impl`, plus the leaf-package subpaths `@obsidion/core/types` and `@obsidion/core/constants`. Custom resolver runs **before** the metro.config.js alias map, so this table is the authoritative source for these specifiers — keep it in sync if a new wrapper or leaf subpath gets added.
5. **Crypto / KZG / HPKE / oxide special-cases** → `@crate-crypto/node-eth-kzg` (per-arch
   `.node` binaries → mock), `@hpke/common` and `@hpke/dhkem-x25519` (routed to their ESM
   `mod.js` entries to dodge UMD wrappers Metro can't trace), `@hpke/core` (swapped for a
   pure-JS X25519 shim), and `@oxide/tee-attestation` Node-only subpaths (`fixtures/*`,
   `nitro_attestation/verify_nitro_attestation`) → mock
6. **Node.js built-in subpaths** → `fs/promises`, `stream/promises`, `util/types`,
   `svelte/store` (early interception); `@aztec/bb-prover/*` → native-prover mock
7. **strictExportsBypass** → packages whose `exports` map omits subpaths their own compiled
   CJS still requires (`@noble/hashes/crypto`, `multiformats/basics` and friends) resolved to
   the file directly to skip Metro's strict-exports check
8. **@aztec workspace subpaths** → Dynamic resolution to fork `dest/` folders
   (`@aztec/foundation`, `@aztec/simulator`); `@aztec/aztec.js` / `@aztec/stdlib` forced to the
   mobile workspace copy
9. **@oxide/\* packages** → Mapped to the vendored `vendor/oxide/yarn-project/<pkg>/dest/` files
10. **TypeScript ESM imports** → `.js` → `.ts` resolution
11. **TypeScript path aliases** → `src/*` in front-core/sdk
12. **Default resolver** → With `.pnpm` store fallback

This is the high-level order; `metroResolvers/index.js` is the authoritative source for the
exact set of special-cased specifiers and their conditions.

### Why Custom Resolver for Certain Modules?

Some modules need custom resolver handling instead of `extraNodeModules`:

```javascript
// Metro treats these as Node.js built-ins, not resolvable via extraNodeModules
if (moduleName === "fs/promises") {
  return { type: "sourceFile", filePath: path.resolve(__dirname, "../mocks/fs-mock.js") }
}

// util/types - used by @aztec/native in msgpack_channel.js
// Must intercept here for release builds that resolve from root .pnpm store
if (moduleName === "util/types") {
  return { type: "sourceFile", filePath: path.resolve(__dirname, "../mocks/util-types-mock.js") }
}

// Must intercept early to prevent Metro from resolving svelte internals
// which use #client/constants (subpath imports Metro doesn't support)
if (moduleName === "svelte/store") {
  return { type: "sourceFile", filePath: path.resolve(__dirname, "../mocks/svelte-store-mock.js") }
}
```

**Why custom resolver instead of extraNodeModules?**

1. **`fs/promises`**: Metro treats this as a Node.js built-in, not a package
2. **`util/types`**: Release builds resolve `@aztec/native` from root workspace's `.pnpm` store
   where mobile's `extraNodeModules` doesn't apply
3. **`svelte/store`**: Must intercept early to prevent Metro from diving into svelte internals

### @aztec Workspace Subpath Resolution

```javascript
// @aztec/foundation/fields -> ../aztec/foundation/dest/fields/index.js
const workspacePackages = ["@aztec/foundation", "@aztec/simulator"]

for (const pkg of workspacePackages) {
  if (moduleName.startsWith(pkg + "/")) {
    const subpath = moduleName.slice(pkg.length + 1)
    const pkgDir = pkg.split("/")[1]
    const basePath = path.resolve(__dirname, `../../aztec/${pkgDir}/dest/${subpath}`)
    // Try basePath.js and basePath/index.js
  }
}
```

### .pnpm Store Fallback

When default resolution fails, the resolver searches:

1. Regular `node_modules` (hoisted packages)
2. `.pnpm` structure in mobile workspace
3. `.pnpm` structure in root workspace

This handles packages with missing or incorrect `exports` fields.

---

## mocks/ Directory

Custom mock implementations for Node.js modules:

| File                              | Purpose                                                          |
| --------------------------------- | ---------------------------------------------------------------- |
| `fs-mock.js`                      | Throws helpful errors, exports `promises` for async              |
| `net-mock.js`                     | Empty module (network sockets not supported)                     |
| `crypto-mock.js`                  | Uses `react-native-get-random-values`                            |
| `node-util-mock.js`               | Partial implementation of Node.js `util`                         |
| `util-types-mock.js`              | Type checking functions for msgpack_channel.js                   |
| `async_hooks-mocks.js`            | No-op AsyncLocalStorage                                          |
| `child_process-empty.js`          | Empty module                                                     |
| `module-mock.js`                  | No-op createRequire                                              |
| `stream-mock.js`                  | Mock for `stream` / `stream/promises` (used by bb.js CRS code)   |
| `url-mock.js`                     | Mock for the `url` Node built-in                                 |
| `worker_threads-mock.js`          | Mock for `worker_threads` (no threads on RN)                     |
| `bb-prover-mock.js`               | Mocks `@aztec/bb-prover` WASM/Node prover (native prover instead)|
| `crate-crypto-node-eth-kzg-mock.js` | Hard-fail-at-call mock for `@crate-crypto/node-eth-kzg` `.node` binaries |
| `hpke-core-mobile.js`             | `@hpke/core` shim swapping X25519 KEM for the pure-JS variant    |
| `oxide-tee-attestation-mock.js`   | Mocks the Node-only `@oxide/tee-attestation` subpaths            |
| `svelte-store-mock.js`            | Minimal svelte/store implementation                              |

### fs-mock.js

Provides helpful error messages when code tries to use filesystem:

```javascript
const createError = (method, path) => {
  return new Error(
    `[React Native] fs.${method}("${path}") is not supported.\n` +
      `File system operations are not available in React Native.`,
  )
}

const fs = {
  readFileSync: (path) => {
    throw createError("readFileSync", path)
  },
  writeFileSync: (path) => {
    throw createError("writeFileSync", path)
  },
  // ...etc
}

// Also exports promises API for fs/promises imports
fs.promises = {
  readFile: async (path) => {
    throw createError("readFile", path)
  },
  // ...etc
}
```

### crypto-mock.js

Routes to `react-native-get-random-values` for cryptographic randomness:

```javascript
module.exports = {
  getRandomValues: (array) => {
    require("react-native-get-random-values")
    return global.crypto.getRandomValues(array)
  },
  randomBytes: (size) => {
    const array = new Uint8Array(size)
    global.crypto.getRandomValues(array)
    return Buffer.from(array)
  },
}
```

### svelte-store-mock.js

Minimal implementation to satisfy imports from dependencies that use svelte:

```javascript
function writable(value) {
  let current = value
  const subscribers = new Set()

  return {
    subscribe(fn) {
      subscribers.add(fn)
      fn(current)
      return () => subscribers.delete(fn)
    },
    set(newValue) {
      current = newValue
      subscribers.forEach((fn) => fn(current))
    },
    update(fn) {
      this.set(fn(current))
    },
  }
}
```

---

## polyfills.ts

Runtime polyfills that must be loaded before any other code:

```typescript
// Must be first import in index.ts
import "./polyfills"
```

### What It Provides

| Polyfill                          | Why Needed                                                              |
| --------------------------------- | ----------------------------------------------------------------------- |
| `TextEncoder/Decoder`             | Used by Aztec for string encoding                                       |
| `BigInt`                          | Used extensively in cryptographic operations                            |
| `crypto.getRandomValues`          | Cryptographic randomness via native module                              |
| `crypto.randomBytes`              | Node.js style random bytes                                              |
| `crypto.subtle`                   | WebCrypto SubtleCrypto via `react-native-quick-crypto` (HPKE HKDF path) |
| `Buffer`                          | Binary data handling                                                    |
| `Uint8Array.prototype.toString`   | Honors encoding args (hex/base64) Hermes otherwise ignores on Uint8Array|
| `Uint8Array.prototype.copy`       | Adds Buffer-style `.copy()` (Hermes `subarray` returns plain Uint8Array)|
| `Set.prototype.intersection`      | Set method missing on Hermes                                            |
| `WeakRef`                         | Used by Aztec SDK for caching (no-op deref in RN)                       |
| `FinalizationRegistry`            | Used by Aztec SDK for cleanup (no-op in RN)                             |
| `process.env`                     | Environment variables from expo-constants                               |
| `performance.now()`               | Timing API                                                              |
| Circular-dependency warning silencing | Drops `console.warn` for Aztec require-cycle noise                 |
| AbortError suppression            | Drops `console.error` + LogBox noise for user-initiated cancel aborts   |

### WeakRef/FinalizationRegistry

These are no-op implementations since React Native doesn't support them:

```typescript
global.WeakRef = class WeakRef<T extends object> {
  private _ref: T
  constructor(target: T) {
    this._ref = target
  }
  deref(): T | undefined {
    return this._ref
  }
}

global.FinalizationRegistry = class FinalizationRegistry<T> {
  constructor(callback: (heldValue: T) => void) {
    /* no-op */
  }
  register(target: object, heldValue: T): void {
    /* no-op */
  }
  unregister(unregisterToken: object): boolean {
    return false
  }
}
```

### Circular Dependency Warning Silencing

Aztec packages have many circular dependencies that produce noisy warnings:

```typescript
const silenceCircularWarnings = () => {
  const patterns = ["Require cycle:", "require cycles are allowed", "circular dependency"]
  const originalWarn = console.warn

  console.warn = (...args) => {
    const message = args.join(" ")
    if (patterns.some((p) => message.includes(p))) return
    originalWarn.apply(console, args)
  }
}
```

---

## Troubleshooting

### "Unable to resolve module X"

1. Check if module needs a polyfill in `extraNodeModules`
2. Check if it's a subpath import needing custom resolver handling
3. Check if package is being blocked by `blockList`
4. Enable debug: `METRO_RESOLVER_DEBUG=1 pnpm start`

### "Attempted to import module not listed in exports"

This is usually a warning (not error). Metro falls back to file-based resolution. If it causes
issues, add handling in the custom resolver's `.pnpm` fallback section.

### "#client/constants" or Similar Subpath Import Errors

Some packages use Node.js subpath imports (`#name` in package.json `imports` field) that Metro
doesn't support. Solution: mock the entire package at an earlier point (like we do with
`svelte/store`).

### SHA-1 or Symlink Errors

Ensure the symlink targets are in `watchFolders` and their `node_modules` are in `blockList`.

---

## Adding New Polyfills

1. **For npm packages**: Add to `extraNodeModules` with `require.resolve("package")`
2. **For custom mocks**: Create file in `mocks/`, add to `extraNodeModules`
3. **For subpath imports**: Add handling in `metroResolvers/index.js`
4. **For runtime globals**: Add to `polyfills.ts`
