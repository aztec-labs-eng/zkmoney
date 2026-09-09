/**
 * Metro Config for Obsidion Wallet Mobile
 *
 * This configuration works with the nested monorepo structure:
 * - packages/mobile/ is a separate pnpm workspace with pnpm.overrides
 * - pnpm.overrides forces all deps to use local @aztec/foundation, pxe, simulator, etc.
 * - Wrapper packages (front-core-mobile, sdk-mobile) ensure front-core
 *   and sdk use mobile Aztec forks while remaining environment-agnostic
 * - Metro resolvers handle:
 *   1. Node.js polyfills/mocks (fs, net, crypto, etc.)
 *   2. Workspace package resolution
 *   3. Blocking irrelevant backend packages
 *
 * Key: pnpm.overrides + wrapper packages do the heavy lifting at install time,
 * Metro just needs to resolve the actual files correctly.
 */
const { getDefaultConfig } = require("expo/metro-config")
const path = require("path")
const { createCustomResolver } = require("./metroResolvers")
const config = getDefaultConfig(__dirname)

// Explicit projectRoot — pnpm workspace hoisting can cause Metro to resolve
// the parent packages/mobile/ as root instead of wallet-mobile/
config.projectRoot = __dirname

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
// TRANSFORMER CONFIG
// ============================================================================

config.transformer = {
  ...config.transformer,
  minifierConfig: {
    ...config.transformer?.minifierConfig,
    warnings: false,
  },
  // Required for Expo Router file-based routing
  unstable_allowRequireContext: true,
}

// ============================================================================
// RESOLVER CONFIG
// ============================================================================

// Configure aliases
config.resolver.alias = {
  ...(config.resolver.alias || {}),
  // Fix ethers v6 compatibility
  "ethers/utils": "ethers",
  // Force a single react-native instance from wallet-mobile
  "react": path.resolve(__dirname, "node_modules/react"),
  "react-native": path.resolve(__dirname, "node_modules/react-native"),

  // Force workspace packages to use mobile-specific wrappers
  // These are handled by custom resolver, but kept here for clarity and potential performance
  "@obsidion/front-core": path.resolve(__dirname, "../obsidion/front-core-mobile/src/index.ts"),
  "@obsidion/sdk": path.resolve(__dirname, "../obsidion/sdk-mobile/src/index.ts"),

  // Point -impl packages directly to SOURCE files (not dist) to avoid built dependencies
  "@obsidion/contracts": path.resolve(__dirname, "../../contracts/src/index.ts"),
  "@obsidion/front-core-impl": path.resolve(__dirname, "../../front-core/src/index.ts"),
  "@obsidion/sdk-impl": path.resolve(__dirname, "../../sdk/src/index.ts"),
  // @obsidion/core — leaf workspace package with three named subpath exports.
  // Alias all to SOURCE so Metro doesn't fall through to dist/ via the
  // package.json exports map (matches how the other @obsidion packages
  // above are resolved here). `oxide` is reached transitively — @obsidion/
  // contracts' OxideEnvRegistryClient imports the canonical manifest extractor
  // from it.
  "@obsidion/core/types": path.resolve(__dirname, "../../core/src/types/index.ts"),
  "@obsidion/core/constants": path.resolve(__dirname, "../../core/src/constants/index.ts"),
  "@obsidion/core/oxide": path.resolve(__dirname, "../../core/src/oxide/index.ts"),
}

// Add ES module support
config.resolver.sourceExts = [...(config.resolver.sourceExts || []), "mjs"]

// Node.js polyfills and mocks
// Most Node.js module handling is centralized here.
// Note: Subpath imports like "fs/promises" are handled in metroResolvers/index.js
// because Metro treats them as Node.js built-ins, not resolvable packages.
config.resolver.extraNodeModules = {
  // polyfills (browser-compatible implementations)
  "assert": require.resolve("assert"),
  "buffer": require.resolve("buffer"),
  "process": require.resolve("process/browser"),
  "path": require.resolve("path-browserify"),
  "tty": require.resolve("tty-browserify"),
  // this is needed due to lmdb-v2 in kv-store. only needed for release build.
  "os": require.resolve("os-browserify/browser"),

  // mock modules (custom implementations for React Native)
  "fs": require.resolve("./mocks/fs-mock.js"),
  "node:fs": require.resolve("./mocks/fs-mock.js"),
  // "fs/promises": require.resolve("./mocks/fs-mock.js"), // fs-mock.js exports promises
  "net": require.resolve("./mocks/net-mock.js"),
  "crypto": require.resolve("./mocks/crypto-mock.js"),
  "util": require.resolve("./mocks/node-util-mock.js"),
  "util/types": require.resolve("./mocks/util-types-mock.js"),
  "node:util": require.resolve("./mocks/node-util-mock.js"),
  "child_process": require.resolve("./mocks/child_process-empty.js"),
  "stream": require.resolve("./mocks/stream-mock.js"),
  "@aztec/bb-prover/client": require.resolve("./mocks/bb-prover-mock.js"),
  "@aztec/bb-prover/client/lazy": require.resolve("./mocks/bb-prover-mock.js"),
  "worker_threads": require.resolve("./mocks/worker_threads-mock.js"),
  "url": require.resolve("./mocks/url-mock.js"),
  "node:path": require.resolve("path-browserify"),
  "node:url": require.resolve("./mocks/url-mock.js"),
  "node:child_process": require.resolve("./mocks/child_process-empty.js"),
  // Complete the `node:`-prefixed builtin set (node:fs/util/path/url/child_process
  // are above; crypto/os/process were missing). RN has no Node crypto/os/process,
  // so map them to the same shims as their bare counterparts.
  "node:crypto": require.resolve("./mocks/crypto-mock.js"),
  "node:os": require.resolve("os-browserify/browser"),
  "node:process": require.resolve("process/browser"),
  "async_hooks": require.resolve("./mocks/async_hooks-mocks.js"),
  "module": require.resolve("./mocks/module-mock.js"),
  // Note: svelte/store is handled in metroResolvers/index.js (must intercept early
  // to prevent Metro from resolving svelte internals with #client/constants)
}

// Helper to create blockList regex from paths
const createBlockRegex = (relativePath) => {
  const fullPath = path.resolve(__dirname, relativePath)
  const escapedPath = fullPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`${escapedPath}/.*`)
}

// Exclude irrelevant workspace packages from Metro graph
config.resolver.blockList = exclusionList([
  // Entire irrelevant workspace packages
  ...["../../backend"].map(createBlockRegex),

  // Block node_modules and dist in front-core/sdk
  ...["../../front-core/node_modules", "../../front-core/dist"].map(createBlockRegex),

  // For sdk, block specific problematic packages
  ...["../../sdk/node_modules/@aztec", "../../sdk/dist"].map(createBlockRegex),

  // Block node_modules and dist in contracts, and the retired-version artifact store: Metro
  // cannot code-split, so a stray import of `@obsidion/contracts/vendored` must fail the bundle
  // rather than inline every vendored JSON into the binary.
  ...[
    "../../contracts/node_modules",
    "../../contracts/dist",
    "../../contracts/src/artifacts/vendored",
  ].map(createBlockRegex),

  // Block node_modules and dist in core (use source via alias)
  ...["../../core/node_modules", "../../core/dist"].map(createBlockRegex),

  // Block wrapper packages' node_modules
  ...["../obsidion/front-core-mobile/node_modules", "../obsidion/sdk-mobile/node_modules"].map(
    createBlockRegex,
  ),

  // Block node_modules in mobile workspace packages (Metro should only use 'dest' folders)
  ...["../aztec/foundation", "../noir/acvm_rn_js", "../noir/noirc_abi_rn", "../aztec/bb-rn.js"].map(
    (pkg) => createBlockRegex(`${pkg}/node_modules`),
  ),

  // Block test files and helpers — these are Vitest-only and must not land in the RN bundle.
  // Added as literal regexes (not via createBlockRegex) because these are content-based
  // patterns, not path prefixes.
  /.*\.test\.tsx?$/,
  /.*\/__test-helpers__\/.*/,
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
 *   "@aztec/noir-acvm_js": "workspace:*",
 *   "@aztec/noir-noirc_abi": "workspace:*",
 *   "@aztec/bb.js": "workspace:*",
 *   "@obsidion/front-core-mobile": "workspace:*",
 *   "@obsidion/sdk-mobile": "workspace:*"
 * }
 *
 * NOTE: @aztec/bb-prover and @aztec/kv-store are NOT overridden.
 * - @aztec/bb-prover: We mock WASM provers and inject @obsidion/aztec-react-native-prover
 * - @aztec/kv-store: We mock IndexedDB and use @obsidion/aztec-sqlite-store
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
// NOTE: We DON'T include paths to symlinked packages (front-core, sdk)
// because they have pnpm symlinks that cause SHA-1 errors. Custom resolvers handle them.
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, "node_modules"), // wallet-mobile's node_modules (primary)
  path.resolve(__dirname, "../node_modules"), // packages/mobile/node_modules (for workspace deps)
  // IMPORTANT: The parent node_modules contains all transitive dependencies of
  // front-core and sdk thanks to pnpm workspace hoisting.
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

// Watch folders - Metro watches these for file changes
// With unstable_enableSymlinks = true, Metro needs to watch all directories
// that symlinks point to, including their node_modules for SHA-1 computation.
//
// IMPORTANT: every directory listed here is crawled by Watchman on cold start
// AND every file change inside it triggers a Metro graph invalidation. Heavy
// non-JS subdirectories inside these roots (Rust target/, XCFrameworks/, iOS
// build artifacts) are excluded by per-package .watchmanconfig files at the
// package root (see ../aztec/bb-rn.js/.watchmanconfig and the noir/*
// equivalents) — that's where the cold-start / RSS win comes from for the
// native packages. We do NOT trim node_modules / .pnpm out of watchFolders:
// with unstable_enableSymlinks=true, Metro follows pnpm symlinks during
// resolution and then needs the resolved target reachable from a watched
// root in order to compute SHA-1. Removing them produces:
//   "Failed to get the SHA-1 for: .../expo-router/entry.js"
config.watchFolders = [
  // Mobile workspace packages (source files)
  path.resolve(__dirname, "../aztec/foundation"),
  // v4 native-crypto graft (generationV4Resolver resolves @aztec/foundation/crypto/<bb-dep> here).
  path.resolve(__dirname, "../aztec/foundation-v4"),
  path.resolve(__dirname, "../aztec/bb-rn.js"),
  path.resolve(__dirname, "../noir/acvm_rn_js"),
  path.resolve(__dirname, "../noir/noirc_abi_rn"),
  // Mobile wrapper packages
  path.resolve(__dirname, "../obsidion/front-core-mobile"),
  path.resolve(__dirname, "../obsidion/sdk-mobile"),
  // Frozen-generation (v4) sdk wrapper + its snapshot tree. sdk-mobile-v4
  // re-exports @obsidion/sdk-impl-v4 (generations/v4/sdk) and the 4.3.0
  // @aztec/* install (generations/v4/node_modules), all resolved v4-origin
  // via generationV4Resolver — Metro must watch both to compute their SHA-1.
  path.resolve(__dirname, "../obsidion/sdk-mobile-v4"),
  // Frozen-generation (v4) kernel-prover wrapper; its vendored impl lives
  // under generations/v4/prover (covered by the entry below).
  path.resolve(__dirname, "../obsidion/prover-mobile-v4"),
  path.resolve(__dirname, "../generations/v4"),
  path.resolve(__dirname, "../../proving-progress"),
  path.resolve(__dirname, "../obsidion/aztec-react-native-prover"),
  path.resolve(__dirname, "../obsidion/aztec-react-native-simulator"),
  path.resolve(__dirname, "../obsidion/aztec-sqlite-store"),
  path.resolve(__dirname, "../obsidion/react-native-keys"),
  // Main workspace packages (linked via link: protocol from wrappers)
  path.resolve(__dirname, "../../front-core"),
  path.resolve(__dirname, "../../contracts"),
  path.resolve(__dirname, "../../core"),
  path.resolve(__dirname, "../../sdk"),
  // The config-profile leaf, reached through its own exports map (dist/). Watched because
  // `link:` puts it outside every root above and Metro cannot SHA-1 what it cannot watch.
  path.resolve(__dirname, "../../config-client"),
  // Parent node_modules for transitive dependencies. Required because pnpm
  // symlinks inside wallet-mobile/node_modules resolve into ../node_modules
  // (and into .pnpm beneath it) — Metro needs those paths watchable to
  // compute SHA-1 for symlinked packages.
  path.resolve(__dirname, "../node_modules"),
  // pnpm content-addressed stores. Same reason: workspace packages and
  // transitive deps from front-core/sdk are symlinked here and Metro needs
  // SHA-1 computation to succeed. Big crawl on cold start, but mandatory
  // with unstable_enableSymlinks=true.
  path.resolve(__dirname, "../node_modules/.pnpm"), // mobile workspace .pnpm
  path.resolve(__dirname, "../../../node_modules/.pnpm"), // ROOT workspace .pnpm
  // Vendored oxide packages. The custom @oxide/* resolver in
  // metroResolvers/index.js maps subpath imports directly into the
  // vendor's compiled `dest/` files, but Metro still needs the parent
  // directory watched so it can compute SHA-1 for the resolved files.
  // Watch the whole `vendor/oxide/yarn-project` tree because all imported
  // oxide packages (oxide-client, tee, l1-contracts, ...) live under it.
  path.resolve(__dirname, "../../../vendor/oxide/yarn-project"),
  // The refund/escape-door circuit artifacts: refund-proof's compiled
  // `dest/*/artifact.js` imports `../../../../noir-projects/<c>/target/<c>.json`,
  // which resolves into this tree. Must be watched so Metro can serve the JSON
  // (the resolver rewrite in metroResolvers/index.js anchors the path).
  path.resolve(__dirname, "../../../vendor/oxide/noir-projects"),
]

module.exports = config
