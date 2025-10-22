# Metro Resolution Fix for @aztec/stdlib/abi

## Problem

Metro bundler was unable to resolve `@aztec/stdlib/abi` from `src/patches/schemaFix.ts`, showing
error:

```
Unable to resolve "@aztec/stdlib/abi" from "src/patches/schemaFix.ts"
```

## Root Cause

**Metro's default resolver doesn't handle `exports` maps correctly with pnpm symlinks.**

The `metro.config.js` had two issues:

1. **Incorrect `nodeModulesPaths` configuration:**
```javascript
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, "node_modules"),
  path.resolve(__dirname, "../node_modules"), // ❌ Wrong - no direct @aztec packages here
  path.resolve(__dirname, "../node_modules/.pnpm"), // ❌ Wrong - .pnpm is not a node_modules path
]
```

2. **Custom resolver was disabled** - The `resolveFromMobileNodeModules` function (which handles `exports` maps) was commented out, so Metro fell back to its default resolver which doesn't correctly resolve subpath exports like `@aztec/stdlib/abi` when the package is symlinked via pnpm.

### Why This Failed

1. **Metro's default resolver doesn't parse `exports` maps with symlinks** - When `@aztec/stdlib` is a symlink to `.pnpm/.../@aztec/stdlib`, Metro's default resolver fails to read the `package.json` exports map and resolve `@aztec/stdlib/abi` → `dest/abi/index.js`

2. **`../node_modules` doesn't contain `@aztec/stdlib` directly** - With pnpm, packages are stored
   in `.pnpm/@aztec+stdlib@2.0.3_...` and symlinked from `wallet-mobile/node_modules/@aztec/stdlib`

3. **`.pnpm` is not a valid `nodeModulesPaths` entry** - Metro's `nodeModulesPaths` expects
   directories that contain `node_modules` subdirectories, not the `.pnpm` store itself

## Solution

### 1. Enable custom resolver for `exports` maps (metroResolvers/index.js:277-290)

```javascript
// Try mobile node_modules (for @aztec deps with exports maps)
// This handles packages like @aztec/stdlib that use exports maps which Metro's default resolver doesn't handle well with pnpm symlinks
const mobileNodeModules = resolveFromMobileNodeModules(moduleName)
if (mobileNodeModules) {
  if (DEBUG)
    console.log(`[resolver:mobile-node_modules] ${moduleName} -> ${mobileNodeModules.filePath}`)
  return mobileNodeModules
}

// Try other workspace packages (@obsidion/front-core, @obsidion/sdk)
const obsidion = tryResolveObsidionPkg(moduleName)
if (obsidion) {
  if (DEBUG) console.log(`[resolver:obsidion] ${moduleName} -> ${obsidion.filePath}`)
  return obsidion
}
```

The `resolveFromMobileNodeModules` function in `utils.js` correctly:
- Parses subpath imports (e.g., `@aztec/stdlib/abi` → package: `@aztec/stdlib`, subpath: `/abi`)
- Reads the `package.json` exports map
- Resolves the subpath to the actual file (e.g., `./abi` → `dest/abi/index.js`)
- Follows re-exports (e.g., `index.js` → `abi.js`)

### 2. Fixed `nodeModulesPaths` (metro.config.js:161-166)

```javascript
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, "node_modules"), // ✅ Only wallet-mobile's node_modules
  // Metro follows symlinks from here to .pnpm store automatically
]
```

### 3. Fixed `watchFolders` (metro.config.js:186-200)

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
  // ✅ pnpm store - Metro needs to watch this for SHA-1 computation
  path.resolve(__dirname, "../node_modules/.pnpm"),
]
```

**Key distinction:**

- `nodeModulesPaths`: Where Metro looks for `node_modules` directories (resolution starting points)
- `watchFolders`: Directories Metro watches for file changes and SHA-1 computation (includes symlink
  targets)

## Verification

After the fix, Node.js resolution works correctly:

```bash
$ node -e "console.log(require.resolve('@aztec/stdlib/abi', {paths: [__dirname]}))"
/Users/.../packages/mobile/node_modules/.pnpm/@aztec+stdlib@2.0.3_debug@4.4.3_typescript@5.7.3/node_modules/@aztec/stdlib/dest/abi/index.js
```

Metro now follows the same resolution path:

1. Looks in `wallet-mobile/node_modules/@aztec/stdlib` (from `nodeModulesPaths`)
2. Follows symlink to `.pnpm/@aztec+stdlib@.../node_modules/@aztec/stdlib` (via
   `unstable_enableSymlinks = true`)
3. Resolves subpath `/abi` using package.json `exports` map to `dest/abi/index.js`
4. Computes SHA-1 for the file (via `watchFolders` including `.pnpm`)

## Related Configuration

These settings work together to enable pnpm symlink resolution:

```javascript
// Enable symlink following (REQUIRED for pnpm)
config.resolver.unstable_enableSymlinks = true

// Watch the .pnpm store for SHA-1 computation
config.watchFolders = [
  // ... other folders ...
  path.resolve(__dirname, "../node_modules/.pnpm"),
]

// Only specify actual node_modules directories
config.resolver.nodeModulesPaths = [path.resolve(__dirname, "node_modules")]
```

## Testing

To verify Metro can resolve the module:

```bash
# 1. Check symlink structure
readlink packages/mobile/wallet-mobile/node_modules/@aztec/stdlib
# Should show: ../../../node_modules/.pnpm/@aztec+stdlib@2.0.3_debug@4.4.3_typescript@5.7.3/node_modules/@aztec/stdlib

# 2. Check file exists
ls packages/mobile/node_modules/.pnpm/@aztec+stdlib@*/node_modules/@aztec/stdlib/dest/abi/index.js
# Should show the file

# 3. Test Node.js resolution
cd packages/mobile/wallet-mobile
node -e "console.log(require.resolve('@aztec/stdlib/abi', {paths: [__dirname]}))"
# Should resolve successfully

# 4. Restart Metro with cache clear
pnpm start --reset-cache
```

## Summary

The fix has two parts:

1. **Enable custom resolver** - Uncommented `resolveFromMobileNodeModules` to handle `exports` maps correctly with pnpm symlinks
2. **Simplify Metro config** - Removed incorrect `nodeModulesPaths` entries and properly configured `watchFolders` to include the `.pnpm` store

**Key insight:** Metro's default resolver doesn't correctly handle package.json `exports` maps when packages are symlinked via pnpm. The custom resolver in `utils.js` manually reads the `package.json`, parses the `exports` map, and resolves subpath imports correctly.
