/**
 * Metro Resolver for Nested Monorepo
 *
 * ARCHITECTURE OVERVIEW:
 * =====================
 *
 * packages/mobile/ is a separate pnpm workspace with pnpm.overrides:
 *
 *   {
 *     "pnpm": {
 *       "overrides": {
 *         "@aztec/foundation": "workspace:*",
 *         "@aztec/pxe": "workspace:*",
 *         "@aztec/simulator": "workspace:*",
 *         "@aztec/kv-store": "workspace:*",
 *         "@aztec/bb-prover": "workspace:*"
 *       }
 *     }
 *   }
 *
 * This forces ALL dependencies (including deep sub-deps like @aztec/stdlib)
 * to use local workspace versions at INSTALL TIME.
 *
 * WHAT OVERRIDES SOLVE:
 * =====================
 * ✅ Dual-type errors (all packages see same @aztec/foundation types)
 * ✅ Build-time type conflicts (TypeScript compilation works)
 * ✅ hash.js symlink issues (everything resolved at install time)
 * ✅ Consistent package versions across mobile workspace
 *
 * WHAT METRO RESOLVERS STILL NEED TO DO:
 * =======================================
 * 1. Node.js polyfills/mocks (fs, net, crypto -> React Native equivalents)
 * 2. Block irrelevant packages (backend, wallet-web, example-app)
 * 3. Handle special cases (ethers/utils, svelte/store)
 * 4. Workspace package resolution (front-core, aztec-contracts symlinks)
 *
 * NOTE: The heavy lifting (forcing deps to use local packages) is done by
 * pnpm.overrides at install time. Metro just needs to find the actual files.
 */
const path = require("path")
// Debug flags (opt-in via env)
const DEBUG = process.env.METRO_RESOLVER_DEBUG === "1"
const TRACE_RN = process.env.METRO_RESOLVER_TRACE_RN === "1"
const TRACE_WRAP_RN = process.env.METRO_TRACE_WRAP_RN === "1"

const { tryResolveMobilePkg } = require("./pxe")
const { tryResolveFoundation } = require("./foundation")
const { tryResolveNodePolyfill } = require("./nodePolyfills")
const { tryResolveObsidionPkg } = require("./obsidion")
const { resolveFromMobileNodeModules } = require("./utils")

/**
 * Main resolver function
 *
 * Priority order:
 * 1. Node.js polyfills/mocks (fs, net, etc. -> empty or React Native equivalents)
 * 2. Foundation (forked) - explicit resolution for @aztec/foundation subpaths
 * 3. Mobile forks (pxe, simulator, kv-store, bb-prover) - explicit resolution
 * 4. Mobile node_modules (exports-only packages resolved via pnpm.overrides)
 * 5. Other workspace packages (@zkpassport, @nemi-fi, @obsidion)
 * 6. Default Metro resolver (fallback)
 */
const createCustomResolver = (defaultResolver) => {
  return (context, moduleName, platform) => {
    // CRITICAL: NEVER intercept React Native core modules
    // Let Metro's default resolver handle them to ensure native bridge works correctly
    // if (
    //   moduleName === "react-native" ||
    //   moduleName.startsWith("react-native/") ||
    //   moduleName.startsWith("@react-native/") ||
    //   moduleName.startsWith("@react-native-community/")
    // ) {
    //   return defaultResolver(context, moduleName, platform)
    // }
    if (
      moduleName === "react" ||
      // moduleName === "react-dom" ||
      moduleName === "react-native" ||
      moduleName.startsWith("react/") ||
      // moduleName.startsWith("react-dom/") ||
      moduleName.startsWith("react-native/") ||
      moduleName.startsWith("@react-native/") ||
      moduleName.startsWith("@react-native-community/")
    ) {
      return defaultResolver(context, moduleName, platform)
    }

    // // 0) RN relative imports (for tracing) – only when enabled
    // if (TRACE_WRAP_RN && context && context.originModulePath) {
    //   const origin = context.originModulePath || ""
    //   const isRNLib = origin.includes(
    //     `${path.sep}node_modules${path.sep}react-native${path.sep}Libraries${path.sep}`,
    //   )
    //   if (isRNLib) {
    //     // Match common relative specifiers inside RN, e.g. "../Utilities/PixelRatio"
    //     if (/Utilities\/(PixelRatio)$/.test(moduleName)) {
    //       console.log("[resolver:wrap:rel]", moduleName, "(from)", origin)
    //       return {
    //         type: "sourceFile",
    //         filePath: path.resolve(__dirname, "./wrappers/PixelRatioWrap.js"),
    //       }
    //     }
    //     if (/Utilities\/(Dimensions)$/.test(moduleName)) {
    //       console.log("[resolver:wrap:rel]", moduleName, "(from)", origin)
    //       return {
    //         type: "sourceFile",
    //         filePath: path.resolve(__dirname, "./wrappers/DimensionsWrap.js"),
    //       }
    //     }
    //     if (/StyleSheet\/(StyleSheet)$/.test(moduleName)) {
    //       console.log("[resolver:wrap:rel]", moduleName, "(from)", origin)
    //       return {
    //         type: "sourceFile",
    //         filePath: path.resolve(__dirname, "./wrappers/StyleSheetWrap.js"),
    //       }
    //     }
    //     if (/Utilities\/(DeviceInfo)$/.test(moduleName)) {
    //       console.log("[resolver:wrap:rel]", moduleName, "(from)", origin)
    //       return {
    //         type: "sourceFile",
    //         filePath: path.resolve(__dirname, "./wrappers/DeviceInfoWrap.js"),
    //       }
    //     }
    //   }
    // }
    // // 1) HARD EXIT for React Native core modules (never intercept RN internals)
    // if (
    //   moduleName === "react-native" ||
    //   moduleName.startsWith("react-native/") ||
    //   moduleName.startsWith("@react-native/") ||
    //   moduleName.startsWith("@react-native-community/")
    // ) {
    //   // Optional debug wrappers for RN internals
    //   if (TRACE_WRAP_RN) {
    //     console.log(`[resolver:wrap] ${moduleName}`)
    //     if (moduleName === "react-native/Libraries/Utilities/Dimensions") {
    //       console.log("DimensionsWrap for", moduleName)
    //       return {
    //         type: "sourceFile",
    //         filePath: path.resolve(__dirname, "./wrappers/DimensionsWrap.js"),
    //       }
    //     }
    //     if (moduleName === "react-native/Libraries/Utilities/PixelRatio") {
    //       console.log("PixelRatioWrap for", moduleName)
    //       return {
    //         type: "sourceFile",
    //         filePath: path.resolve(__dirname, "./wrappers/PixelRatioWrap.js"),
    //       }
    //     }
    //     if (moduleName === "react-native/Libraries/Utilities/DeviceInfo") {
    //       console.log("DeviceInfoWrap for", moduleName)
    //       return {
    //         type: "sourceFile",
    //         filePath: path.resolve(__dirname, "./wrappers/DeviceInfoWrap.js"),
    //       }
    //     }
    //     if (moduleName === "react-native/Libraries/StyleSheet/StyleSheet") {
    //       console.log("StyleSheetWrap for", moduleName)
    //       return {
    //         type: "sourceFile",
    //         filePath: path.resolve(__dirname, "./wrappers/StyleSheetWrap.js"),
    //       }
    //     }

    //     console.log("Default resolver for", moduleName)
    //   }
    //   return defaultResolver(context, moduleName, platform)
    // }

    // // Optional minimal tracing for RN core (enable with METRO_RESOLVER_TRACE_RN=1)
    // if (
    //   TRACE_RN &&
    //   (moduleName === "react-native" ||
    //     moduleName === "react-native/Libraries/StyleSheet/StyleSheet")
    // ) {
    //   const r = defaultResolver(context, moduleName, platform)
    //   if (TRACE_RN) {
    //     console.log(
    //       `[resolver:rn] ${moduleName} -> ${r && r.filePath} (from ${context.originModulePath})`,
    //     )
    //   }
    //   return r
    // }
    // (Removed direct log+return for PixelRatio to allow shim below to take effect)

    // Shim PixelRatio (DISABLED) - leave for future debugging
    // if (moduleName === "react-native/Libraries/Utilities/PixelRatio") {
    //   const shimPath = path.resolve(__dirname, "./shims/PixelRatio.js")
    //   if (DEBUG || TRACE_RN) console.log(`[resolver:shim] PixelRatio -> ${shimPath}`)
    //   return {
    //     type: "sourceFile",
    //     filePath: shimPath,
    //   }
    // }

    // Shim Dimensions (DISABLED) - leave for future debugging
    // if (moduleName === "react-native/Libraries/Utilities/Dimensions") {
    //   const shimPath = path.resolve(__dirname, "./shims/Dimensions.js")
    //   if (DEBUG || TRACE_RN) console.log(`[resolver:shim] Dimensions -> ${shimPath}`)
    //   return {
    //     type: "sourceFile",
    //     filePath: shimPath,
    //   }
    // }

    // (RN hard-exit handled at the very top)

    // if (moduleName === "react-native-web" || moduleName.startsWith("react-native-web/")) {
    //   throw new Error(
    //     `Attempted to import react-native-web on native platform (${platform}). ` +
    //       `This indicates a configuration error. Module: ${moduleName} from ${context.originModulePath}`,
    //   )
    // }

    // // CRITICAL: Never intercept react-native core modules
    // // Let Metro's default resolver handle them to ensure native bridge works
    // if (moduleName === "react-native" || moduleName.startsWith("react-native/")) {
    //   return defaultResolver(context, moduleName, platform)
    // }

    // // Also skip other React Native core packages
    // if (
    //   moduleName.startsWith("@react-native/") ||
    //   moduleName.startsWith("@react-native-community/")
    // ) {
    //   return defaultResolver(context, moduleName, platform)
    // }

    // if (platform === "ios" || platform === "android") {
    //   if (moduleName === "react-native-web" || moduleName.startsWith("react-native-web/")) {
    //     throw new Error(
    //       `❌ Attempted to import react-native-web on ${platform}. ` +
    //         `This is a configuration error. Check imports in: ${context.originModulePath}`,
    //     )
    //   }
    // }

    // // Skip custom resolver for react-native core
    // if (moduleName === "react-native" || moduleName.startsWith("react-native/")) {
    //   return defaultResolver(context, moduleName, platform)
    // }

    // const isBlockedPath = (p) =>
    //   !!p &&
    //   (p.includes(`${path.sep}packages${path.sep}backend${path.sep}`) ||
    //     p.includes(`${path.sep}packages${path.sep}example-app${path.sep}`) ||
    //     p.includes(`${path.sep}packages${path.sep}wallet-web${path.sep}`))
    // const isInNodeModules = (p) => !!p && p.includes(`${path.sep}node_modules${path.sep}`)
    // const isInMobileFork = (p) =>
    //   !!p && p.includes(`${path.sep}packages${path.sep}mobile${path.sep}`)
    // const isInWorkspace = (p) =>
    //   !!p && p.includes(`${path.sep}packages${path.sep}`) && !isBlockedPath(p)
    // const allow = (res) => {
    //   if (!res) return null
    //   const p = res.filePath
    //   if (!p) return null
    //   if (isBlockedPath(p)) return null
    //   // Allow files from node_modules, mobile forks, or other workspace packages (front-core, aztec-contracts)
    //   if (!isInNodeModules(p) && !isInMobileFork(p) && !isInWorkspace(p)) return null
    //   return res
    // }

    // // Try forked foundation
    // const foundation = allow(tryResolveFoundation(moduleName))
    // if (foundation) {
    //   if (DEBUG) console.log(`[resolver:foundation] ${moduleName} -> ${foundation.filePath}`)
    //   return foundation
    // }

    // // Try mobile forks (pxe, simulator, kv-store, bb-prover)
    // const mobile = allow(tryResolveMobilePkg(moduleName))
    // if (mobile) {
    //   if (DEBUG) console.log(`[resolver:pxe] ${moduleName} -> ${mobile.filePath}`)
    //   return mobile
    // }

    // Try Node.js polyfills and mocks
    // const nodePolyfill = allow(tryResolveNodePolyfill(moduleName))
    // if (nodePolyfill) {
    //   if (DEBUG)
    //     console.log(
    //       `[resolver:polyfill] ${moduleName} -> ${
    //         nodePolyfill.type === "empty" ? "empty" : nodePolyfill.filePath
    //       }`,
    //     )
    //   return nodePolyfill
    // }
    const nodePolyfill = tryResolveNodePolyfill(moduleName)
    if (nodePolyfill) {
      if (DEBUG)
        console.log(
          `[resolver:polyfill] ${moduleName} -> ${
            nodePolyfill.type === "empty" ? "empty" : nodePolyfill.filePath
          }`,
        )
      return nodePolyfill
    }

    // // Try forked foundation (MUST come before mobile node_modules to override @aztec/foundation imports)
    // const foundation = tryResolveFoundation(moduleName)
    // if (foundation) {
    //   if (DEBUG) console.log(`[resolver:foundation] ${moduleName} -> ${foundation.filePath}`)
    //   return foundation
    // }

    // // Try mobile node_modules (for @aztec deps with exports maps)
    // // This handles packages like @aztec/stdlib that use exports maps which Metro's default resolver doesn't handle well with pnpm symlinks
    // const mobileNodeModules = resolveFromMobileNodeModules(moduleName)
    // if (mobileNodeModules) {
    //   if (DEBUG)
    //     console.log(`[resolver:mobile-node_modules] ${moduleName} -> ${mobileNodeModules.filePath}`)
    //   return mobileNodeModules
    // }

    // // Try other workspace packages (@obsidion/front-core, @obsidion/sdk)
    // const obsidion = tryResolveObsidionPkg(moduleName)
    // if (obsidion) {
    //   if (DEBUG) console.log(`[resolver:obsidion] ${moduleName} -> ${obsidion.filePath}`)
    //   return obsidion
    // }

    // Fallback to default resolver (always return its result to avoid null errors)
    const defaultResolution = defaultResolver(context, moduleName, platform)
    if (DEBUG && defaultResolution && defaultResolution.filePath) {
      console.log(
        `[resolver:default] ${moduleName} -> ${defaultResolution.filePath} (from ${context.originModulePath})`,
      )
    }
    if (defaultResolution && defaultResolution.filePath) {
      const p = defaultResolution.filePath
      // if (isBlockedPath(p)) {
      //   throw new Error(`Module "${moduleName}" resolved to blocked path: ${p}`)
      // }
    }
    return defaultResolution
  }
}

/**
 * HISTORICAL NOTE: hash.js SHA-1 Error (SOLVED)
 * ==============================================
 *
 * Previous Error:
 * Metro has encountered an error: SHA-1 for file
 * .../foundation/node_modules/Hash.js/lib/hash.js is not computed.
 *
 * Root Cause:
 * - Mobile packages use @aztec/foundation (forked)
 * - @aztec/foundation depends on hash.js from npm
 * - BUT sub-dependencies like @aztec/stdlib (imported by mobile packages)
 *   also depend on @aztec/foundation@2.0.3 from npm
 * - This created dual installs of foundation -> dual installs of hash.js
 * - pnpm symlinks + macOS case sensitivity (Hash.js vs hash.js) caused
 *   Metro to try resolving from pnpm store, failing SHA-1 computation
 *
 * Solution: Nested Monorepo with pnpm.overrides
 * - packages/mobile/ is now a separate workspace
 * - pnpm.overrides forces ALL deps to use workspace:* versions
 * - No more dual installs -> no more symlink issues
 * - All packages resolve from mobile/node_modules consistently
 *
 * Result: ✅ hash.js error completely eliminated
 */

module.exports = { createCustomResolver }
