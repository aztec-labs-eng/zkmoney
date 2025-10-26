const path = require("path")
const EMPTY = require("./empty")

/**
 * Node.js polyfills and mocks for React Native
 * Handles fs, crypto, process, path, and other Node-only modules
 */

const fs = require("fs")

const tryResolveNodePolyfill = (moduleName) => {
  // Block Node.js core modules that don't work in React Native
  // if (moduleName === "fs/promises" || moduleName === "fs" || moduleName === "net") {
  //   return { type: "sourceFile", filePath: EMPTY }
  // }
  // nodePolyfills.js line 13-15
  if (moduleName === "fs/promises" || moduleName === "fs" || moduleName === "net") {
    return {
      type: "empty", // Use Metro's built-in empty type, no filePath needed
    }
  }

  // // Mock @aztec/ethereum - Node.js-specific L1 deployment code
  // if (moduleName === "@aztec/ethereum" || moduleName.startsWith("@aztec/ethereum/")) {
  //   return {
  //     filePath: path.resolve(__dirname, "../mocks/@aztec/ethereum.ts"),
  //     type: "sourceFile",
  //   }
  // }

  // Mock @aztec/bb.js (we use bb-rn.js instead)
  // if (moduleName === "@aztec/bb.js") {
  //   return {
  //     filePath: path.resolve(__dirname, "../mocks/@aztec/bb.js/index.ts"),
  //     type: "sourceFile",
  //   }
  // }

  if (moduleName === "@aztec/bb.js") {
    return {
      filePath: path.resolve(__dirname, "../../bb-rn.js/dest/index.js"),
      type: "sourceFile",
    }
  }

  // // Mock @aztec/noir-acvm_js (we use acvm_rn_js instead)
  // if (moduleName === "@aztec/noir-acvm_js") {
  //   return {
  //     filePath: path.resolve(__dirname, "../mocks/@aztec/noir-acvm_js.ts"),
  //     type: "sourceFile",
  //   }
  // }

  // pnpm.overrides and workspace:../acvm_rn_js were not enough.
  if (moduleName === "@aztec/noir-acvm_js") {
    return {
      filePath: path.resolve(__dirname, "../../acvm_rn_js/dest/index.js"),
      type: "sourceFile",
    }
  }

  // Resolve @aztec/noir-noirc_abi to noirc_abi_rn
  if (moduleName === "@aztec/noir-noirc_abi") {
    return {
      filePath: path.resolve(__dirname, "../../noirc_abi_rn/dest/index.js"),
      type: "sourceFile",
    }
  }

  // Handle ethers v6 compatibility
  if (moduleName === "ethers/utils") {
    return {
      filePath: path.resolve(__dirname, "../mocks/ethers-utils-mock.js"),
      type: "sourceFile",
    }
  }

  // Handle svelte/store - not compatible with React Native
  if (moduleName === "svelte/store") {
    return {
      filePath: path.resolve(__dirname, "../mocks/svelte-store-mock.js"),
      type: "sourceFile",
    }
  }

  // Block hash.js - causes case-sensitivity SHA-1 errors on macOS + already handled by @noble/hashes
  // if (moduleName === "hash.js") {
  //   return {
  //     type: "empty",
  //   }
  // }
  // if (moduleName === "hash.js" || moduleName === "Hash.js") {
  //   // Resolve to the actual pnpm store location
  //   const hashJsPath = path.resolve(
  //     __dirname,
  //     "../../../../node_modules/.pnpm/hash.js@1.1.7/node_modules/hash.js/lib/hash.js",
  //   )
  //   return {
  //     filePath: hashJsPath,
  //     type: "sourceFile",
  //   }
  // }
  // if (moduleName === "hash.js" || moduleName === "Hash.js") {
  //   // Resolve directly to .pnpm store, bypassing symlinks
  //   try {
  //     const hashPath = require.resolve("hash.js/lib/hash.js", {
  //       paths: [path.resolve(__dirname, "../../../node_modules")],
  //     })
  //     return {
  //       filePath: hashPath,
  //       type: "sourceFile",
  //     }
  //   } catch {}
  //   return null // fallback to default
  // }

  return null
}

module.exports = { tryResolveNodePolyfill }
