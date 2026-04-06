const { getDefaultConfig } = require("expo/metro-config")
const path = require("path")

const config = getDefaultConfig(__dirname)

config.projectRoot = __dirname

// Compatible with both Metro <0.77 and >=0.80
let exclusionList
try {
  exclusionList = require("metro-config/src/defaults/exclusionList")
} catch (err) {
  try {
    const { exclusionList: exList } = require("metro-config")
    exclusionList = exList
  } catch (innerErr) {
    exclusionList = () => new RegExp("$^")
  }
}

// ============================================================================
// RESOLVER CONFIG
// ============================================================================

config.resolver.alias = {
  ...(config.resolver.alias || {}),
  "react": path.resolve(__dirname, "node_modules/react"),
  "react-native": path.resolve(__dirname, "node_modules/react-native"),
}

config.resolver.sourceExts = [...(config.resolver.sourceExts || []), "mjs"]

// Node.js polyfills and mocks
config.resolver.extraNodeModules = {
  "assert": require.resolve("assert"),
  "buffer": require.resolve("buffer"),
  "process": require.resolve("process/browser"),

  "fs": path.resolve(__dirname, "mocks/fs-mock.js"),
  "net": path.resolve(__dirname, "mocks/net-mock.js"),
  "crypto": path.resolve(__dirname, "mocks/crypto-mock.js"),
  "util": path.resolve(__dirname, "mocks/node-util-mock.js"),
  "util/types": path.resolve(__dirname, "mocks/util-types-mock.js"),
  "node:util": path.resolve(__dirname, "mocks/node-util-mock.js"),
  "child_process": path.resolve(__dirname, "mocks/child_process-empty.js"),
  "node:child_process": path.resolve(__dirname, "mocks/child_process-empty.js"),
  "stream": path.resolve(__dirname, "mocks/stream-mock.js"),
  "worker_threads": path.resolve(__dirname, "mocks/worker_threads-mock.js"),
  "url": path.resolve(__dirname, "mocks/url-mock.js"),
  "async_hooks": path.resolve(__dirname, "mocks/async_hooks-mocks.js"),
  "module": path.resolve(__dirname, "mocks/module-mock.js"),
}

// Helper to create blockList regex from paths
const createBlockRegex = (relativePath) => {
  const fullPath = path.resolve(__dirname, relativePath)
  const escapedPath = fullPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`${escapedPath}/.*`)
}

config.resolver.blockList = exclusionList([
  ...["../../backend", "../../l1-bridge"].map(createBlockRegex),
  ...["../../front-core/node_modules", "../../front-core/dist"].map(createBlockRegex),
  ...["../../aztec-contracts/node_modules", "../../aztec-contracts/dist"].map(createBlockRegex),
  ...[
    "../aztec/foundation",
    "../aztec/pxe",
    "../noir/acvm_rn_js",
    "../noir/noirc_abi_rn",
    "../aztec/bb-rn.js",
  ].map((pkg) => createBlockRegex(`${pkg}/node_modules`)),
  // Block scripts/ — it has its own node_modules with upstream bb.js
  createBlockRegex("./scripts"),
])

config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, "node_modules"),
  path.resolve(__dirname, "../node_modules"),
]

config.resolver.unstable_enableSymlinks = true
config.resolver.unstable_enablePackageExports = true
config.resolver.unstable_conditionNames = ["react-native", "browser", "require"]

// ============================================================================
// WATCH FOLDERS
// ============================================================================

config.watchFolders = [
  path.resolve(__dirname, "../aztec/foundation"),
  path.resolve(__dirname, "../aztec/bb-rn.js"),
  path.resolve(__dirname, "../node_modules"),
  path.resolve(__dirname, "../node_modules/.pnpm"),
]

module.exports = config
