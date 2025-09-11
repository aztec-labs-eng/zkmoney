# @aztec/foundation Redirect Solution

This document explains how the wallet-mobile package enforces the use of the forked
`@aztec/foundation` library for all packages (including `front-core` and `aztec-contracts`) without
requiring changes outside the wallet-mobile package.

## Problem

The `wallet-mobile` package uses a forked version of `@aztec/foundation` located at `./foundation`
that replaces cryptographic operations with HTTP calls to a BB server. However, the `front-core` and
`aztec-contracts` packages still import from the original `@aztec/foundation` package, creating
inconsistencies and potential compatibility issues.

## Solution

The solution uses Metro's custom resolver to intercept ALL `@aztec/foundation` imports and redirect
them to the local forked version. This works at the bundler level, so it affects all packages that
get bundled through Metro, including `front-core` and `aztec-contracts`.

### Implementation Details

1. **Metro Resolver Enhancement**: The `metro.config.js` file includes a comprehensive resolver
   that:

   - Intercepts all imports that start with `@aztec/foundation`
   - Handles both base package imports (`@aztec/foundation`) and sub-path imports
     (`@aztec/foundation/crypto`, `@aztec/foundation/fields`, etc.)
   - Redirects them to the corresponding files in `./foundation/dest/`
   - Falls back to normal resolution if the forked foundation doesn't have the requested module

2. **Forked Foundation Structure**: The forked foundation at `./foundation/`:

   - Maintains the same export structure as the original `@aztec/foundation`
   - Uses relative imports internally to avoid circular dependencies
   - Replaces cryptographic operations with BB server HTTP calls
   - Gets built to `./foundation/dest/` with proper TypeScript compilation

3. **Package Dependencies**:
   - `wallet-mobile` depends on `"@aztec/foundation": "file:./foundation"`
   - This creates a local file dependency that Metro can resolve
   - Other packages (`front-core`, `aztec-contracts`) continue to use their normal dependencies

### Key Code Changes

#### Metro Configuration

```javascript
// PRIORITY: Redirect ALL @aztec/foundation imports to our forked version
if (moduleName.startsWith("@aztec/foundation")) {
  const foundationPath = path.resolve(__dirname, "foundation")

  // Handle base package import (@aztec/foundation)
  if (moduleName === "@aztec/foundation") {
    const mainFile = path.join(foundationPath, "dest/index.js")
    if (require("fs").existsSync(mainFile)) {
      return { filePath: mainFile, type: "sourceFile" }
    }
  }

  // Handle sub-path imports (@aztec/foundation/crypto, etc.)
  // ... (see metro.config.js for full implementation)
}
```

#### Fixed Circular Dependencies

The forked foundation files were updated to use relative imports instead of `@aztec/foundation`
imports:

```javascript
// Before (circular dependency)
import { randomBytes } from "@aztec/foundation/crypto"
import type { Fr } from "@aztec/foundation/fields"

// After (relative imports)
import { randomBytes } from "../crypto/random/index.js"
import type { Fr } from "../fields/fields.js"
```

### Benefits

1. **No External Changes Required**: The solution works entirely within `wallet-mobile` without
   requiring changes to `front-core` or `aztec-contracts`
2. **Comprehensive Coverage**: All `@aztec/foundation` imports from any bundled package get
   redirected
3. **Maintainable**: The forked foundation can be updated independently
4. **Fallback Safety**: If the forked foundation is missing exports, it falls back to the original
   resolution
5. **Development Friendly**: Clear logging shows when redirects are happening

### Usage

When running the mobile app:

1. Metro bundler processes all imports
2. Any `@aztec/foundation` import gets intercepted
3. The resolver checks if the forked foundation has the requested module
4. If found, it redirects to the local version
5. If not found, it falls back to normal resolution

This ensures that all cryptographic operations go through the BB server client instead of direct
WebAssembly calls, making the app compatible with React Native's limitations.

### Debugging

Enable debug logging by uncommenting the console.log statements in the metro resolver to see which
modules are being redirected:

```javascript
console.log(`🔄 Redirecting ${moduleName} to forked foundation: ${resolvedPath}`)
```
