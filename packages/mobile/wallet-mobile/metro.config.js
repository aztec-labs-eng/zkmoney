const { getDefaultConfig } = require("expo/metro-config")
const path = require("path")
const exclusionList = require("metro-config/src/defaults/exclusionList")
const { createCustomResolver } = require("./metroResolvers")

const config = getDefaultConfig(__dirname)

// ============================================================================
// CIRCULAR DEPENDENCY WARNING SUPPRESSION
// ============================================================================

const silenceCircularWarnings = () => {
  const originalWarn = console.warn
  console.warn = (...args) => {
    const message = args.join(" ")
    if (message.includes("Require cycle:") || message.includes("require cycles are allowed")) {
      return
    }
    originalWarn.apply(console, args)
  }
}

silenceCircularWarnings()

// ============================================================================
// TRANSFORMER CONFIG
// ============================================================================

config.transformer = {
  ...config.transformer,
  minifierConfig: {
    ...config.transformer?.minifierConfig,
    warnings: false,
  },
  getTransformOptions: async () => ({
    transform: {
      experimentalImportSupport: false,
      inlineRequires: false,
    },
  }),
}

// ============================================================================
// SERIALIZER CONFIG
// ============================================================================

const originalCreateModuleIdFactory = config.serializer?.createModuleIdFactory
config.serializer = {
  ...config.serializer,
  createModuleIdFactory: originalCreateModuleIdFactory || (() => (path) => path),
  processModuleFilter: (module) => {
    return true
  },
}

// ============================================================================
// RESOLVER CONFIG
// ============================================================================

// Configure aliases
config.resolver.alias = {
  ...(config.resolver.alias || {}),
  // Fix ethers v6 compatibility
  "ethers/utils": "ethers",
  // Map bb-rn.js to local workspace entry
  "bb-rn.js": path.resolve(__dirname, "../bb-rn.js/dest/index.js"),
}

// Add ES module support
config.resolver.sourceExts = [...(config.resolver.sourceExts || []), "mjs"]

// Node.js polyfills
config.resolver.extraNodeModules = {
  util: require.resolve("util/"),
  buffer: require.resolve("buffer/"),
  process: require.resolve("process/browser"),
  path: require.resolve("path-browserify"),
  fs: require.resolve("./mocks/fs-mock.js"),
  crypto: require.resolve("./mocks/crypto-mock.js"),
}

// Exclude irrelevant workspace packages from Metro graph (prevents SHA-1 errors)
config.resolver.blockList = exclusionList([
  // Entire backend package
  new RegExp(
    `${path.resolve(__dirname, "../../backend").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
  // Entire example-app package
  new RegExp(
    `${path.resolve(__dirname, "../../example-app").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
  // Entire wallet-web package
  new RegExp(
    `${path.resolve(__dirname, "../../wallet-web").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
])

// Custom resolver using modular resolvers
config.resolver.resolveRequest = createCustomResolver(
  config.resolver.resolveRequest ||
    ((context, moduleName, platform) => {
      return context.resolveRequest(context, moduleName, platform)
    }),
)

// ============================================================================
// WORKSPACE CONFIGURATION
// ============================================================================

// Node modules paths - add mobile package node_modules so Metro can find @aztec deps
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, "node_modules"),
  path.resolve(__dirname, "../pxe/node_modules"),
  path.resolve(__dirname, "../simulator/node_modules"),
  path.resolve(__dirname, "../bb-prover/node_modules"),
  path.resolve(__dirname, "../kv-store/node_modules"),
  path.resolve(__dirname, "../foundation/node_modules"),
  path.resolve(__dirname, "../bb-rn.js/node_modules"),
  path.resolve(__dirname, "../acvm_rn_js/node_modules"),
  path.resolve(__dirname, "../../aztec-contracts/node_modules"),
  path.resolve(__dirname, "../../front-core/node_modules"),
  path.resolve(__dirname, "../../../node_modules"),
  path.resolve(__dirname, "../../../node_modules/.pnpm"),
]

// Enable symlink resolution for pnpm
config.resolver.unstable_enableSymlinks = true

// Watch folders for pnpm workspace
// NOTE: Don't add individual node_modules dirs - they're pnpm symlinks that cause SHA-1 errors
// Metro resolves deps via unstable_enableSymlinks + nodeModulesPaths + root node_modules
config.watchFolders = [
  path.resolve(__dirname, "../../../node_modules"),
  path.resolve(__dirname, "../../aztec-contracts"),
  path.resolve(__dirname, "../../front-core"),
  path.resolve(__dirname, "../foundation"),
  path.resolve(__dirname, "../bb-rn.js"),
  path.resolve(__dirname, "../pxe"),
  path.resolve(__dirname, "../simulator"),
  path.resolve(__dirname, "../bb-prover"),
  path.resolve(__dirname, "../kv-store"),
  path.resolve(__dirname, "../acvm_rn_js"),
]

module.exports = config
