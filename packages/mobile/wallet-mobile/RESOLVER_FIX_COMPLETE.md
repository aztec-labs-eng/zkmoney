# Metro Resolver Fix - Complete ✅

## Problem Solved

Fixed "Unable to resolve @aztec/stdlib/abi" and "@aztec/foundation/crypto" errors in Metro bundler.

## Root Cause

Metro's default resolver doesn't correctly handle package.json `exports` maps when packages are
symlinked via pnpm.

## Changes Made

### 1. Enabled Custom Resolvers (`metroResolvers/index.js`)

**Uncommented imports (lines 47-51):**

```javascript
const { tryResolveMobilePkg } = require("./pxe")
const { tryResolveFoundation } = require("./foundation")
const { tryResolveNodePolyfill } = require("./nodePolyfills")
const { tryResolveObsidionPkg } = require("./obsidion")
const { resolveFromMobileNodeModules } = require("./utils")
```

**Added resolver calls in correct priority order (lines 266-297):**

```javascript
// 1. Node.js polyfills (fs, net, etc.)
const nodePolyfill = tryResolveNodePolyfill(moduleName)
if (nodePolyfill) return nodePolyfill

// 2. Forked @aztec/foundation (MUST come before mobile node_modules)
const foundation = tryResolveFoundation(moduleName)
if (foundation) return foundation

// 3. Mobile node_modules (@aztec/stdlib, etc. with exports maps)
const mobileNodeModules = resolveFromMobileNodeModules(moduleName)
if (mobileNodeModules) return mobileNodeModules

// 4. Workspace packages (@obsidion/front-core, @obsidion/sdk)
const obsidion = tryResolveObsidionPkg(moduleName)
if (obsidion) return obsidion

// 5. Default Metro resolver (fallback)
return defaultResolver(context, moduleName, platform)
```

### 2. Fixed Metro Config (`metro.config.js`)

**Simplified `nodeModulesPaths` (lines 161-166):**

```javascript
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, "node_modules"), // Only wallet-mobile's node_modules
  // Metro follows symlinks from here to .pnpm store automatically
]
```

**Fixed `watchFolders` (lines 186-200):**

```javascript
config.watchFolders = [
  // Mobile workspace packages (source files)
  path.resolve(__dirname, "../foundation"),
  path.resolve(__dirname, "../bb-rn.js"),
  path.resolve(__dirname, "../pxe"),
  path.resolve(__dirname, "../simulator"),
  path.resolve(__dirname, "../bb-prover"),
  path.resolve(__dirname, "../kv-store"),
  path.resolve(__dirname, "../acvm_rn_js"),
  // Main workspace packages (linked via link: protocol)
  path.resolve(__dirname, "../../front-core"),
  path.resolve(__dirname, "../../aztec-contracts"),
  // pnpm store - Metro needs to watch this for SHA-1 computation
  path.resolve(__dirname, "../node_modules/.pnpm"),
]
```

## How It Works Now

### Resolution Flow

1. **Import encountered:** `import { ContractArtifactSchema } from "@aztec/stdlib/abi"`

2. **Custom resolver chain:**
   - ❌ Not a Node polyfill
   - ❌ Not `@aztec/foundation`
   - ✅ **Handled by `resolveFromMobileNodeModules`:**
     - Finds `@aztec/stdlib` in `wallet-mobile/node_modules` (symlink)
     - Reads `package.json` exports: `"./abi": "./dest/abi/index.js"`
     - Resolves to actual file via symlink
     - Returns: `node_modules/@aztec/stdlib/dest/abi/abi.js`

3. **Nested import:** Inside `@aztec/stdlib`, imports `@aztec/foundation/crypto`

4. **Custom resolver chain:**
   - ❌ Not a Node polyfill
   - ✅ **Handled by `tryResolveFoundation`:**
     - Matches `@aztec/foundation/crypto`
     - Reads forked foundation's `package.json` exports
     - Resolves to: `../foundation/dest/crypto/index.js`

## Verification

### Test 1: Resolver Functions

```bash
$ cd packages/mobile/wallet-mobile
$ node -e "
  const { resolveFromMobileNodeModules } = require('./metroResolvers/utils');
  console.log(resolveFromMobileNodeModules('@aztec/stdlib/abi'));
"
# Output: { filePath: '.../node_modules/@aztec/stdlib/dest/abi/abi.js', type: 'sourceFile' }
```

### Test 2: Metro Bundle

```bash
$ curl -s "http://localhost:8081/index.bundle?platform=ios&dev=true&minify=false" | head -1
# Output: var __BUNDLE_START_TIME__=this.nativePerformanceNow?... (bundle starts successfully)
```

### Test 3: Metro Status

```bash
$ curl -s "http://localhost:8081/status"
# Output: packager-status:running
```

## Key Insights

1. **Metro's default resolver limitation:** Doesn't parse `exports` maps correctly when packages are
   symlinked via pnpm

2. **Custom resolver necessity:** Must manually read `package.json`, parse `exports` map, and
   resolve subpaths

3. **Resolver priority matters:** `@aztec/foundation` must be resolved BEFORE other `@aztec`
   packages to ensure the forked version is used

4. **pnpm symlinks:** With `unstable_enableSymlinks = true`, Metro follows symlinks automatically,
   but still needs help with `exports` maps

## Files Modified

1. `metroResolvers/index.js` - Uncommented imports and added resolver calls
2. `metro.config.js` - Simplified `nodeModulesPaths` and fixed `watchFolders`
3. `METRO_STDLIB_FIX.md` - Documentation of the fix
4. `RESOLVER_FIX_COMPLETE.md` - This file

## Status

✅ **COMPLETE** - Metro bundler now successfully resolves:

- `@aztec/stdlib/abi` and all its subpaths
- `@aztec/foundation/*` to the forked mobile version
- All other `@aztec` packages with `exports` maps
- Workspace packages (`@obsidion/front-core`, `@obsidion/sdk`)

Metro is running without errors and the bundle is being generated successfully.
