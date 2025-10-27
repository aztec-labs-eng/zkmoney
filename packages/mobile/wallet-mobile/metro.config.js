/**
 * Metro Config for Obsidion Wallet Mobile
 *
 * This configuration works with the nested monorepo structure:
 * - packages/mobile/ is a separate pnpm workspace with pnpm.overrides
 * - pnpm.overrides forces all deps to use local @aztec/foundation, pxe, simulator, etc.
 * - Wrapper packages (front-core-mobile, aztec-contracts-mobile) ensure front-core
 *   and aztec-contracts use mobile Aztec forks while remaining environment-agnostic
 * - Metro resolvers handle:
 *   1. Node.js polyfills/mocks (fs, net, crypto, etc.)
 *   2. Workspace package resolution
 *   3. Blocking irrelevant packages (backend, wallet-web, example-app)
 *
 * Key: pnpm.overrides + wrapper packages do the heavy lifting at install time,
 * Metro just needs to resolve the actual files correctly.
 */
const { getDefaultConfig } = require("expo/metro-config")
const path = require("path")
const exclusionList = require("metro-config/src/defaults/exclusionList")
const { createCustomResolver } = require("./metroResolvers")
// const { resolve } = require("metro-resolver")

const config = getDefaultConfig(__dirname)
// const rnRoot = path.resolve(__dirname, "node_modules/react-native")

// ============================================================================
// CIRCULAR DEPENDENCY WARNING SUPPRESSION
// ============================================================================

// const silenceCircularWarnings = () => {
//   const originalWarn = console.warn
//   console.warn = (...args) => {
//     const message = args.join(" ")
//     if (message.includes("Require cycle:") || message.includes("require cycles are allowed")) {
//       return
//     }
//     originalWarn.apply(console, args)
//   }
// }

// silenceCircularWarnings()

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

// const originalCreateModuleIdFactory = config.serializer?.createModuleIdFactory
// config.serializer = {
//   ...config.serializer,
//   createModuleIdFactory: originalCreateModuleIdFactory || (() => (path) => path),
//   processModuleFilter: (module) => {
//     return true
//   },
// }

// ============================================================================
// RESOLVER CONFIG
// ============================================================================

// Configure aliases
config.resolver.alias = {
  ...(config.resolver.alias || {}),
  // Fix ethers v6 compatibility
  "ethers/utils": "ethers",
  // Map bb-rn.js to local workspace entry
  "@aztec/bb.js": path.resolve(__dirname, "../bb-rn.js/dest/index.js"),
  "bb-rn.js": path.resolve(__dirname, "../bb-rn.js/dest/index.js"),
  "@aztec/noir-acvm_js": path.resolve(__dirname, "../acvm_rn_js/dest/index.js"),
  "@aztec/noir-noirc_abi": path.resolve(__dirname, "../noirc_abi_rn/dest/index.js"),
  // Force a single react-native instance from wallet-mobile
  // "react-native": path.resolve(__dirname, "node_modules/react-native"),
  // "react-native": rnRoot,
  "react": path.resolve(__dirname, "node_modules/react"),
  // "react-dom": path.resolve(__dirname, "node_modules/react-dom"),
  "react-native": path.resolve(__dirname, "node_modules/react-native"),

  // NEW: Force wrapper packages (backup safeguard)
  "@obsidion/front-core": path.resolve(__dirname, "../front-core-mobile/src/index.ts"),
  "@obsidion/sdk": path.resolve(__dirname, "../aztec-contracts-mobile/src/index.ts"),
}

// Add ES module support
config.resolver.sourceExts = [...(config.resolver.sourceExts || []), "mjs"]

// Tell Metro to look for react-native field in package.json before main field
// This ensures React Native-specific entry points are used (e.g., dist/index.native.js)
// config.resolver.resolverMainFields = ["react-native", "main"]

// Node.js polyfills
config.resolver.extraNodeModules = {
  assert: require.resolve("assert/"),
  util: require.resolve("util/"),
  buffer: require.resolve("buffer/"),
  process: require.resolve("process/browser"),
  // process: require.resolve("process"),
  path: require.resolve("path-browserify"),
  fs: require.resolve("./mocks/fs-mock.js"),
  crypto: require.resolve("./mocks/crypto-mock.js"),
  tty: require.resolve("tty-browserify"),
  // "react-native": rnRoot,
  // "react": path.resolve(__dirname, "node_modules/react"),
  // "react-dom": path.resolve(__dirname, "node_modules/react-dom"),
  // "react-native": path.resolve(__dirname, "node_modules/react-native"),
}

// Exclude irrelevant workspace packages from Metro graph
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

  // Block React in front-core and aztec-contracts node_modules to force using wallet-mobile's React
  new RegExp(
    `${path.resolve(__dirname, "../../front-core/node_modules/react").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
  ),
  new RegExp(
    `${path.resolve(__dirname, "../../aztec-contracts/node_modules/react").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
  ),

  // ============================================================================
  // CRITICAL: Block original Aztec packages in front-core and aztec-contracts
  // This forces Metro to use mobile workspace versions instead of npm versions
  // ============================================================================

  // this is what enforced aztec-contracts and front-core to use the mobile workspace versions of the Aztec packages
  // so wrapper pkgs and other measurements are not smth we may need.
  // Block @aztec/* packages in front-core/node_modules
  new RegExp(
    `${path.resolve(__dirname, "../../front-core/node_modules/@aztec").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),

  // Block @aztec/* packages in aztec-contracts/node_modules
  new RegExp(
    `${path.resolve(__dirname, "../../aztec-contracts/node_modules/@aztec").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),

  // Also block in wrapper packages' node_modules (if they exist)
  new RegExp(
    `${path.resolve(__dirname, "../front-core-mobile/node_modules/@aztec").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
  new RegExp(
    `${path.resolve(__dirname, "../aztec-contracts-mobile/node_modules/@aztec").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
])

// Custom resolver DISABLED - causes roundToNearestPixel errors
// Relying on pnpm.overrides + Metro's default resolver instead
config.resolver.resolveRequest = createCustomResolver(
  config.resolver.resolveRequest ||
    ((context, moduleName, platform) => {
      return context.resolveRequest(context, moduleName, platform)
    }),
)

// Enable package.json exports support in Metro (experimental)
config.resolver.unstable_enablePackageExports = true
config.resolver.unstable_conditionNames = ["react-native", "browser", "require"]

// ============================================================================
// NESTED MONOREPO WORKSPACE CONFIGURATION
// ============================================================================

/**
 * packages/mobile/ is a separate pnpm workspace with:
 *
 * pnpm.overrides: {
 *   "@aztec/foundation": "workspace:*",
 *   "@aztec/pxe": "workspace:*",
 *   "@aztec/simulator": "workspace:*",
 *   "@aztec/kv-store": "workspace:*",
 *   "@aztec/bb-prover": "workspace:*"
 * }
 *
 * This forces ALL packages (including deep dependencies like @aztec/stdlib)
 * to use local workspace versions. Benefits:
 * 1. No dual-type errors (all packages see same @aztec/foundation types)
 * 2. No symlink issues (dependencies are properly resolved at install time)
 * 3. Clean builds (TypeScript sees consistent types)
 * 4. No hash.js resolution issues (everything uses same foundation)
 */

// Node modules paths - Metro needs to know where to find installed packages
// The mobile workspace has its own node_modules at packages/mobile/node_modules
// NOTE: We DON'T include paths to symlinked packages (front-core, aztec-contracts)
// because they have pnpm symlinks that cause SHA-1 errors. Custom resolvers handle them.
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, "node_modules"), // wallet-mobile's node_modules
  // path.resolve(__dirname, "../../front-core/node_modules"), // front-core's dependencies
  // path.resolve(__dirname, "../../aztec-contracts/node_modules"), // aztec-contracts dependencies
  // Note: ../node_modules doesn't have direct @aztec packages, they're in .pnpm store
  // Metro follows symlinks from wallet-mobile/node_modules to .pnpm store automatically
  // Avoid resolving from the root-level node_modules to prevent duplicate RN
]

// ENABLE symlink following - required for pnpm to work
// blockList MUST prevent Metro from accessing problematic directories
config.resolver.unstable_enableSymlinks = true

// Also add to hasteIgnorePaths to ensure Metro doesn't index these directories
config.resolver.hasteImplModulePath = undefined
config.watcher = {
  ...config.watcher,
  additionalExts: [],
}
// Watchman config - no need to ignore paths, blockList handles it
config.watchman = {
  ...config.watchman,
}

// Watch folders - Metro watches these for file changes
// With unstable_enableSymlinks = true, Metro needs to watch all directories
// that symlinks point to, including their node_modules for SHA-1 computation.
config.watchFolders = [
  // Mobile workspace packages (source files)
  path.resolve(__dirname, "../foundation"),
  path.resolve(__dirname, "../bb-rn.js"),
  path.resolve(__dirname, "../pxe"),
  path.resolve(__dirname, "../simulator"),
  path.resolve(__dirname, "../bb-prover"),
  path.resolve(__dirname, "../kv-store"),
  path.resolve(__dirname, "../acvm_rn_js"),
  path.resolve(__dirname, "../noirc_abi_rn"),
  // Mobile wrapper packages
  path.resolve(__dirname, "../front-core-mobile"),
  path.resolve(__dirname, "../aztec-contracts-mobile"),
  // Main workspace packages (linked via link: protocol from wrappers)
  path.resolve(__dirname, "../../front-core"),
  path.resolve(__dirname, "../../aztec-contracts"),
  // pnpm store - Metro needs to watch this for SHA-1 computation of symlinked packages
  path.resolve(__dirname, "../node_modules/.pnpm"), // mobile workspace .pnpm (has @aztec/constants)
  path.resolve(__dirname, "../../../node_modules/.pnpm"), // ROOT workspace .pnpm (has @aztec/entrypoints)
]

module.exports = config
