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
const { createCustomResolver } = require("./metroResolvers")
// const { resolve } = require("metro-resolver")

const config = getDefaultConfig(__dirname)
// const rnRoot = path.resolve(__dirname, "node_modules/react-native")

// Compatible with both Metro <0.77 and >=0.80 and PNPM layouts
let exclusionList
try {
  // Standard location for Metro 0.76.x
  exclusionList = require("metro-config/src/defaults/exclusionList")
} catch (err) {
  try {
    // Fallback for Metro >=0.80
    const { exclusionList: exList } = require("metro-config")
    exclusionList = exList
  } catch (innerErr) {
    console.warn(
      "[metro.config.js] Could not resolve exclusionList, defaulting to RegExp()",
      innerErr,
    )
    exclusionList = () => new RegExp("$^") // matches nothing
  }
}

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
  "@aztec/bb.js": path.resolve(__dirname, "../aztec/bb-rn.js/dest/index.js"),
  "@aztec/noir-acvm_js": path.resolve(__dirname, "../noir/acvm_rn_js/dest/index.js"),
  "@aztec/noir-noirc_abi": path.resolve(__dirname, "../noir/noirc_abi_rn/dest/index.js"),
  // Force a single react-native instance from wallet-mobile
  "react": path.resolve(__dirname, "node_modules/react"),
  "react-native": path.resolve(__dirname, "node_modules/react-native"),

  // Force workspace packages to use mobile-specific wrappers
  "@obsidion/front-core": path.resolve(__dirname, "../obsidion/front-core-mobile/src/index.ts"),
  "@obsidion/sdk": path.resolve(__dirname, "../obsidion/aztec-contracts-mobile/src/index.ts"),

  // Point -impl packages directly to SOURCE files (not dist) to avoid built dependencies
  "@obsidion/front-core-impl": path.resolve(__dirname, "../../front-core/src/index.ts"),
  "@obsidion/sdk-impl": path.resolve(__dirname, "../../aztec-contracts/src/index.ts"),
}

// Add ES module support
config.resolver.sourceExts = [...(config.resolver.sourceExts || []), "mjs"]

// Tell Metro to look for react-native field in package.json before main field
// This ensures React Native-specific entry points are used (e.g., dist/index.native.js)
// config.resolver.resolverMainFields = ["react-native", "main"]

// Node.js polyfills
config.resolver.extraNodeModules = {
  // assert: require.resolve("assert/"),
  // util: require.resolve("util/"),
  // buffer: require.resolve("buffer/"),
  assert: require.resolve("assert"),
  util: require.resolve("util"),
  buffer: require.resolve("buffer"),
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

  // ============================================================================
  // CRITICAL: Block problematic packages in front-core and aztec-contracts
  // ============================================================================
  // Block ALL node_modules in front-core (not used for source)
  new RegExp(
    `${path
      .resolve(__dirname, "../../front-core/node_modules")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),

  // For aztec-contracts, only block @aztec packages (we need other deps since we use source files)
  new RegExp(
    `${path
      .resolve(__dirname, "../../aztec-contracts/node_modules/@aztec")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
  // Also block viem and abitype which have issues
  new RegExp(
    `${path
      .resolve(__dirname, "../../aztec-contracts/node_modules/viem")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
  new RegExp(
    `${path
      .resolve(__dirname, "../../aztec-contracts/node_modules/abitype")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),

  // Block dist/build folders - mobile should only use source files
  new RegExp(
    `${path.resolve(__dirname, "../../front-core/dist").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
  new RegExp(
    `${path
      .resolve(__dirname, "../../aztec-contracts/dist")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),

  // Also block wrapper packages' node_modules (if they exist)
  new RegExp(
    `${path
      .resolve(__dirname, "../obsidion/front-core-mobile/node_modules")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
  new RegExp(
    `${path
      .resolve(__dirname, "../obsidion/aztec-contracts-mobile/node_modules")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),

  // ============================================================================
  // CRITICAL: Block node_modules in ALL mobile workspace packages
  // ============================================================================
  // Metro should only use the built 'dest' folders of these packages, not traverse their dependencies
  // All dependencies are properly hoisted to packages/mobile/node_modules by pnpm
  new RegExp(
    `${path
      .resolve(__dirname, "../aztec/foundation/node_modules")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
  new RegExp(
    `${path
      .resolve(__dirname, "../aztec/pxe/node_modules")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
  new RegExp(
    `${path
      .resolve(__dirname, "../aztec/simulator/node_modules")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
  new RegExp(
    `${path
      .resolve(__dirname, "../aztec/bb-prover/node_modules")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
  new RegExp(
    `${path
      .resolve(__dirname, "../aztec/kv-store/node_modules")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
  new RegExp(
    `${path
      .resolve(__dirname, "../noir/acvm_rn_js/node_modules")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
  new RegExp(
    `${path
      .resolve(__dirname, "../noir/noirc_abi_rn/node_modules")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
  ),
  new RegExp(
    `${path
      .resolve(__dirname, "../aztec/bb-rn.js/node_modules")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*`,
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
// RE-ENABLED: Now with universal fallback in metroResolvers/index.js that handles
// packages without proper exports (like @noble/hashes/sha256) by falling back to
// direct file resolution when exports-based resolution fails.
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
 *   "@aztec/bb-prover": "workspace:*",
 *   "@aztec/noir-acvm_js": "workspace:*",
 *   "@aztec/noir-noirc_abi": "workspace:*",
 *   "@aztec/bb.js": "workspace:*",
 *   "@obsidion/front-core-mobile": "workspace:*",
 *   "@obsidion/sdk-mobile": "workspace:*"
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
  path.resolve(__dirname, "node_modules"), // wallet-mobile's node_modules (primary)
  path.resolve(__dirname, "../node_modules"), // packages/mobile/node_modules (for workspace deps)
  // IMPORTANT: The parent node_modules contains all transitive dependencies of
  // front-core and aztec-contracts thanks to pnpm workspace hoisting.
  // This prevents "Unable to resolve module X" errors for packages that are
  // dependencies of our source packages but not direct deps of wallet-mobile.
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
// config.watchman = {
//   ...config.watchman,
// }

// Watch folders - Metro watches these for file changes
// With unstable_enableSymlinks = true, Metro needs to watch all directories
// that symlinks point to, including their node_modules for SHA-1 computation.
config.watchFolders = [
  // Mobile workspace packages (source files)
  path.resolve(__dirname, "../aztec/foundation"),
  path.resolve(__dirname, "../aztec/bb-rn.js"),
  path.resolve(__dirname, "../aztec/pxe"),
  path.resolve(__dirname, "../aztec/simulator"),
  path.resolve(__dirname, "../aztec/bb-prover"),
  path.resolve(__dirname, "../aztec/kv-store"),
  path.resolve(__dirname, "../noir/acvm_rn_js"),
  path.resolve(__dirname, "../noir/noirc_abi_rn"),
  // Mobile wrapper packages
  path.resolve(__dirname, "../obsidion/front-core-mobile"),
  path.resolve(__dirname, "../obsidion/aztec-contracts-mobile"),
  // Main workspace packages (linked via link: protocol from wrappers)
  path.resolve(__dirname, "../../front-core"),
  path.resolve(__dirname, "../../aztec-contracts"),
  // Parent node_modules for transitive dependencies
  path.resolve(__dirname, "../node_modules"),
  // pnpm store - Metro needs to watch this for SHA-1 computation of symlinked packages
  path.resolve(__dirname, "../node_modules/.pnpm"), // mobile workspace .pnpm (has @aztec/constants)
  path.resolve(__dirname, "../../../node_modules/.pnpm"), // ROOT workspace .pnpm (has @aztec/entrypoints)
]

module.exports = config
