const path = require("path")

/**
 * Node.js polyfills and mocks for React Native
 * Handles fs, crypto, process, path, and other Node-only modules
 */

const fs = require("fs")

const tryResolveNodePolyfill = (moduleName) => {
  // Block Node.js core modules that don't work in React Native
  // nodePolyfills.js line 13-15
  if (moduleName === "fs/promises" || moduleName === "fs" || moduleName === "net") {
    return {
      type: "empty", // Use Metro's built-in empty type, no filePath needed
    }
  }

  if (moduleName === "@aztec/bb.js") {
    return {
      filePath: path.resolve(__dirname, "../../aztec/bb-rn.js/dest/index.js"),
      type: "sourceFile",
    }
  }

  // pnpm.overrides and workspace:../acvm_rn_js were not enough.
  if (moduleName === "@aztec/noir-acvm_js") {
    return {
      filePath: path.resolve(__dirname, "../../noir/acvm_rn_js/dest/index.js"),
      type: "sourceFile",
    }
  }

  // Resolve @aztec/noir-noirc_abi to noirc_abi_rn
  if (moduleName === "@aztec/noir-noirc_abi") {
    return {
      filePath: path.resolve(__dirname, "../../noir/noirc_abi_rn/dest/index.js"),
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

  return null
}

module.exports = { tryResolveNodePolyfill }
