const path = require("path")

/**
 * Node.js polyfills and mocks for React Native
 * Handles fs, crypto, process, path, and other Node-only modules
 */

const tryResolveNodePolyfill = (moduleName) => {
  // Block Node.js core modules that don't work in React Native
  // nodePolyfills.js line 13-15
  if (moduleName === "fs/promises" || moduleName === "fs" || moduleName === "net") {
    return {
      type: "empty", // Use Metro's built-in empty type, no filePath needed
    }
  }

  // Handle util/types - used by @aztec/native in msgpack_channel.js
  if (moduleName === "util/types") {
    return {
      filePath: path.resolve(__dirname, "../mocks/util-types-mock.js"),
      type: "sourceFile",
    }
  }

  // if i removed svelte resolver, below error will be thrown:
  // obsidion-wallet/node_modules/.pnpm/svelte@5.43.4/node_modules/svelte/src/internal/client/reactivity/effects.js:36:8: Unable to resolve module #client/constants
  // from obsidion-wallet/node_modules/.pnpm/svelte@5.43.4/node_modules/svelte/src/internal/client/reactivity/effects.js:
  // #client/constants could not be found within the project or in these directories:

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
