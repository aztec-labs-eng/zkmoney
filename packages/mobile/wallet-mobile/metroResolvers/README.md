# Metro Resolvers

Custom Metro module resolution for the Obsidion mobile wallet's nested monorepo architecture.

## Architecture Context

The mobile workspace (`packages/mobile/`) is a **separate pnpm workspace** with `pnpm.overrides`:

```json
{
  "pnpm": {
    "overrides": {
      "@aztec/foundation": "workspace:*",
      "@aztec/pxe": "workspace:*",
      "@aztec/simulator": "workspace:*",
      "@aztec/kv-store": "workspace:*",
      "@aztec/bb-prover": "workspace:*"
    }
  }
}
```

**This handles the heavy lifting:**

- Forces ALL dependencies (including deep sub-deps) to use local workspace versions
- Eliminates dual-type errors (e.g., two different `Fr` classes from different foundation versions)
- Fixes build-time TypeScript compilation issues
- Solves the infamous `hash.js` SHA-1 error from pnpm symlinks

**Metro resolvers complement this by handling:**

- Node.js polyfills/mocks for React Native
- Blocking irrelevant packages
- Special case resolutions

---

## Resolver Files

### `index.js` - Main Resolver Composition

**Purpose:** Orchestrates all resolver modules in priority order.

**Resolution Priority:**

1. **Node.js polyfills/mocks** (`nodePolyfills.js`)
2. **Foundation** (`foundation.js`) - Forked `@aztec/foundation` subpaths
3. **Mobile forks** (`pxe.js`) - Forked pxe, simulator, kv-store, bb-prover
4. **Mobile node_modules** (`utils.cjs`) - Exports-only packages
5. **Workspace packages** (`obsidion.js`) - @zkpassport, @nemi-fi, @obsidion
6. **Default Metro resolver** - Fallback

**Key Functions:**

- `createCustomResolver(defaultResolver)` - Returns the custom resolver function
- `isBlockedPath(path)` - Checks if path is from blocked packages (backend, wallet-web, example-app)
- `allow(resolution)` - Validates resolution is from allowed locations (node_modules or mobile
  packages)

---

### `foundation.js` - Foundation Resolver

**Purpose:** Resolve `@aztec/foundation` and subpaths to the local mobile fork.

**Why Needed:**

- `@aztec/foundation` has many subpath exports (e.g., `/crypto`, `/fields`)
- Metro needs explicit resolution for these subpaths
- pnpm.overrides ensures all deps use this foundation, resolver finds the actual files

**Key Function:**

- `tryResolveFoundation(moduleName)` - Returns `{ filePath, type }` or `null`

**Examples:**

```javascript
tryResolveFoundation("@aztec/foundation")         → foundation/dest/index.js
tryResolveFoundation("@aztec/foundation/crypto")  → foundation/dest/crypto.js
tryResolveFoundation("@aztec/foundation/fields")  → foundation/dest/fields.js
```

**Error Handling:**

- Throws if foundation file doesn't exist (forces failure, no silent npm fallback)
- Logs available exports if export key not found

---

### `pxe.js` - Mobile Forks Resolver

**Purpose:** Resolve forked Aztec packages and their dependencies.

**Handles:**

1. **Mobile forks themselves:**
   - `@aztec/pxe` → `packages/mobile/pxe`
   - `@aztec/simulator` → `packages/mobile/simulator`
   - `@aztec/kv-store` → `packages/mobile/kv-store`
   - `@aztec/bb-prover` → `packages/mobile/bb-prover`
   - `@aztec/acvm_rn_js` → `packages/mobile/acvm_rn_js`

2. **Dependencies of mobile forks:**
   - Uses `resolveFromMobileNodeModules` (from `utils.cjs`)
   - Falls back to `resolveViaNode` for universal resolution
   - Last resort: `resolveBareModuleFile` for bare specifiers

**Key Function:**

- `tryResolveMobilePkg(moduleName)` - Returns `{ filePath, type }` or `null`

**Why Still Needed with pnpm.overrides:**

- Overrides force the versions, but Metro still needs to find the actual entry files
- Handles exports maps (e.g., `@aztec/pxe/client/bundle` → specific export path)

---

### `nodePolyfills.js` - Node.js Polyfill Resolver

**Purpose:** Mock or polyfill Node.js-specific modules for React Native.

**Blocks (returns `{ type: "empty" }`):**

- `fs`, `fs/promises` - File system (not available in React Native)
- `net` - Network sockets (not in RN)
- `hash.js` / `Hash.js` - Case-insensitive block (already handled by @noble/hashes)

**Mocks (returns mock file):**

- `@aztec/ethereum` → `mocks/@aztec/ethereum.ts` (L1 deployment, Node.js only)
- `@aztec/bb.js` → `mocks/@aztec/bb.js/index.ts` (we use bb-rn.js instead)
- `@aztec/noir-acvm_js` → `mocks/@aztec/noir-acvm_js.ts` (we use acvm_rn_js)
- `@aztec/noir-noirc_abi` → `noirc_abi_rn/dest/index.js` (we use noirc_abi_rn native module)
- `ethers/utils` → `mocks/ethers-utils-mock.js` (ethers v6 compatibility)
- `svelte/store` → `mocks/svelte-store-mock.js` (not compatible with RN)

**Key Function:**

- `tryResolveNodePolyfill(moduleName)` - Returns `{ filePath, type }` or `{ type: "empty" }` or
  `null`

**Why Critical:**

- Without mocks, Metro would try to bundle Node.js-specific code
- Would cause runtime errors in React Native environment

---

### `obsidion.js` - Workspace Package Resolver

**Purpose:** Resolve other workspace packages used by wallet-mobile.

**Handles:**

- `@aztec/*` (excluding foundation, handled separately) - From aztec-contracts node_modules
- `@zkpassport/*` - From aztec-contracts node_modules
- `@nemi-fi/*` - From front-core node_modules

**Key Functions:**

- `tryResolveObsidionPkg(moduleName)` - Main resolver
- `resolveFromWorkspace(moduleName, workspaceNodeModules)` - Resolve from specific workspace

**Why Needed:**

- aztec-contracts and front-core are symlinked into mobile workspace
- Their node_modules contain packages not in mobile workspace
- Metro needs explicit paths to find these packages

---

### `utils.cjs` - Common Resolver Utilities

**Purpose:** Shared utility functions for all resolvers.

**Key Functions:**

#### `resolveFromMobileNodeModules(moduleName)`

Resolves packages from mobile package node_modules (pxe, simulator, bb-prover, kv-store,
foundation).

**Why Needed:**

- Handles exports-only packages (e.g., `@aztec/key-store`)
- These packages don't have a `main` field, only `exports` map
- Metro's default resolver can fail on these

**Algorithm:**

1. Check each mobile package's node_modules
2. Read package.json
3. Try `exports` map first (with condition priority: react-native, require, browser, import,
   default)
4. Fallback to `main` field
5. Handle re-exports (e.g., `export * from './dist/index'`)

#### `resolveViaNode(moduleName)`

Universal fallback using Node's `require.resolve` algorithm.

**Why Needed:**

- Finds packages across the entire pnpm workspace
- Handles pnpm's symlink layout
- Works for deeply nested dependencies

#### `resolveBareModuleFile(moduleName)`

Last resort: guesses common entry points.

**Tries:**

- `./index`, `./dist/index`, `./lib/index` (with extension variations)

#### `resolveReExport(filePath, packagePath)`

Handles re-export pattern: `export * from './dist/index'`

**Why Needed:**

- Some packages have a top-level index that just re-exports
- Metro needs the actual file, not the re-export stub

#### `tryResolveWithExtensions(baseDir, relativePath)`

Tries multiple file extensions in React Native priority order.

**Extension Priority:**

```javascript
;[
  ".ios.ts",
  ".native.ts",
  ".ts",
  ".ios.tsx",
  ".native.tsx",
  ".tsx",
  ".mjs",
  ".ios.js",
  ".native.js",
  ".js",
  ".jsx",
  ".json",
  ".cjs",
]
```

**Why This Order:**

- Platform-specific first (.ios._, .native._)
- TypeScript before JavaScript
- ESM (.mjs) before CommonJS (.cjs)

---

## Resolution Flow Example

When Metro encounters `import { Fr } from '@aztec/foundation/fields'`:

1. **`index.js`** receives the module name
2. **`nodePolyfills.js`** - Not a Node.js polyfill, returns `null`
3. **`foundation.js`** - Matches `@aztec/foundation/fields`:
   - Reads `foundation/package.json`
   - Finds `exports["./fields"]` → `"./dest/fields.js"`
   - Returns `{ filePath: ".../foundation/dest/fields.js", type: "sourceFile" }`
4. **Metro** loads the file and continues bundling

**Without Resolver:**

- Metro would use default resolution
- Might find `@aztec/foundation@2.0.3` from npm (if not for overrides)
- Would cause dual-type errors or missing exports

---

## Common Patterns

### Pattern 1: Workspace Package with Exports Map

```javascript
// Package has exports map but no main field
const packageJson = require(path.join(packagePath, "package.json"))
if (packageJson.exports) {
  const target = packageJson.exports["."] || packageJson.exports["./index"]
  const resolved = tryResolveWithExtensions(packagePath, target)
  return { filePath: resolved, type: "sourceFile" }
}
```

### Pattern 2: Re-export Detection

```javascript
// index.js just re-exports
const content = fs.readFileSync(filePath, "utf8")
const reExportMatch = content.match(/^export \* from ['"]\.\/([^'"]+)['"]/)
if (reExportMatch) {
  const targetFile = reExportMatch[1]
  return resolveReExport(targetFile, packagePath)
}
```

### Pattern 3: Platform-Specific Files

```javascript
// Try .ios.ts before .ts
const exts = [".ios.ts", ".native.ts", ".ts", ".tsx", ".js", ".jsx"]
for (const ext of exts) {
  const candidate = basePath + ext
  if (fs.existsSync(candidate)) return candidate
}
```

---

## Debugging

### Enable Resolver Logging

```javascript
// In index.js, add:
console.log(`[Metro] Resolving: ${moduleName}`)
const result = tryResolveFoundation(moduleName)
if (result) console.log(`[Metro] ✅ Foundation resolved to: ${result.filePath}`)
```

### Common Issues

#### Issue: "Cannot find module X"

**Likely Cause:** No resolver handled it, default resolver failed.

**Debug:**

1. Check if `pnpm install` ran in mobile workspace
2. Verify package exists in `mobile/node_modules` or main `node_modules`
3. Add logging to see which resolvers were tried

#### Issue: "Module X has no exported member Y"

**Likely Cause:** Resolver found wrong file or package version.

**Debug:**

1. Check which file was resolved (add logging)
2. Verify exports map in package.json
3. Check if pnpm.overrides is working (should use workspace version)

#### Issue: "SHA-1 for file X is not computed"

**Likely Cause:** Metro is watching a symlinked directory.

**Fix:**

1. Don't add `node_modules` to `watchFolders` in metro.config.js
2. Let Metro resolve via `nodeModulesPaths` + `unstable_enableSymlinks`
3. Use pnpm.overrides to eliminate dual installs

---

## Testing Resolvers

### Test Individual Resolver

```javascript
const { tryResolveFoundation } = require("./foundation")

console.log(tryResolveFoundation("@aztec/foundation")) // Should succeed
console.log(tryResolveFoundation("@aztec/foundation/crypto")) // Should succeed
console.log(tryResolveFoundation("@aztec/bb-prover")) // Should return null
```

### Test Full Resolution Chain

```javascript
const { createCustomResolver } = require("./index")

const mockDefaultResolver = (context, moduleName, platform) => {
  throw new Error(`Default resolver called for: ${moduleName}`)
}

const customResolver = createCustomResolver(mockDefaultResolver)

try {
  const result = customResolver({}, "@aztec/foundation/crypto", "ios")
  console.log("✅ Resolved:", result.filePath)
} catch (e) {
  console.log("❌ Failed:", e.message)
}
```

---

## Future Improvements

### Potential Simplifications

1. **If upstream Aztec adds React Native support:**
   - Could use official packages instead of forks
   - Resolvers could be simplified to just polyfills

2. **If Metro improves exports map handling:**
   - `resolveFromMobileNodeModules` might become unnecessary
   - Default resolver would handle exports-only packages

3. **If we publish mobile packages to npm:**
   - Could use version ranges instead of workspace:\*
   - pnpm.overrides still needed for consistency

### Monitoring

Watch for Metro updates that might affect:

- Symlink resolution (`unstable_enableSymlinks`)
- Exports map handling
- Platform-specific file resolution (.ios._, .native._)

---

## Summary

The Metro resolver system complements the nested monorepo architecture:

- **pnpm.overrides** (build time) → Forces consistent package versions
- **Metro resolvers** (runtime) → Finds the actual files and handles special cases

Together, they solve:

- ✅ Dual-type errors
- ✅ Build-time type conflicts
- ✅ hash.js symlink issues
- ✅ Node.js compatibility in React Native
- ✅ Workspace package resolution

**Key Principle:** Let pnpm.overrides do the heavy lifting at install time. Metro resolvers just
need to find files and handle React Native-specific requirements.
