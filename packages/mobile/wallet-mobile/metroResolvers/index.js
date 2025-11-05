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

const {
  pxeSubpathMap,
  foundationSubpathMap,
  kvStoreSubpathMap,
  simulatorSubpathMap,
  bbProverSubpathMap,
} = require("./modulePath")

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

    // Handle @obsidion packages - redirect to source files via wrapper packages
    if (moduleName === "@obsidion/front-core") {
      const resolved = path.resolve(__dirname, "../../front-core-mobile/src/index.ts")
      if (DEBUG) console.log(`[resolver:obsidion] ${moduleName} -> ${resolved}`)
      return { type: "sourceFile", filePath: resolved }
    }
    if (moduleName === "@obsidion/sdk") {
      const resolved = path.resolve(__dirname, "../../aztec-contracts-mobile/src/index.ts")
      if (DEBUG) console.log(`[resolver:obsidion] ${moduleName} -> ${resolved}`)
      return { type: "sourceFile", filePath: resolved }
    }
    if (moduleName === "@obsidion/front-core-impl") {
      const resolved = path.resolve(__dirname, "../../../front-core/src/index.ts")
      if (DEBUG) console.log(`[resolver:obsidion-impl] ${moduleName} -> ${resolved}`)
      return { type: "sourceFile", filePath: resolved }
    }
    if (moduleName === "@obsidion/sdk-impl") {
      const resolved = path.resolve(__dirname, "../../../aztec-contracts/src/index.ts")
      if (DEBUG) console.log(`[resolver:obsidion-impl] ${moduleName} -> ${resolved}`)
      return { type: "sourceFile", filePath: resolved }
    }

    // Handle @aztec/pxe subpath exports before Haste resolver tries to resolve them
    // Metro's Haste doesn't properly handle package.json exports, so we manually resolve these
    if (moduleName.startsWith("@aztec/pxe/")) {
      const resolved = pxeSubpathMap[moduleName]
      if (resolved) {
        if (DEBUG) console.log(`[resolver:pxe-subpath] ${moduleName} -> ${resolved}`)
        return { type: "sourceFile", filePath: resolved }
      }
    }

    // Handle @aztec/foundation subpath exports
    if (moduleName.startsWith("@aztec/foundation/")) {
      const resolved = foundationSubpathMap[moduleName]
      if (resolved) {
        if (DEBUG) console.log(`[resolver:foundation-subpath] ${moduleName} -> ${resolved}`)
        return { type: "sourceFile", filePath: resolved }
      }
    }

    // Handle @aztec/kv-store subpath exports
    if (moduleName.startsWith("@aztec/kv-store/")) {
      const resolved = kvStoreSubpathMap[moduleName]
      if (resolved) {
        if (DEBUG) console.log(`[resolver:kv-store-subpath] ${moduleName} -> ${resolved}`)
        return { type: "sourceFile", filePath: resolved }
      }
    }

    // Handle @aztec/simulator subpath exports
    if (moduleName.startsWith("@aztec/simulator/")) {
      const resolved = simulatorSubpathMap[moduleName]
      if (resolved) {
        if (DEBUG) console.log(`[resolver:simulator-subpath] ${moduleName} -> ${resolved}`)
        return { type: "sourceFile", filePath: resolved }
      }
    }

    // Handle @aztec/bb-prover subpath exports
    if (moduleName.startsWith("@aztec/bb-prover/")) {
      const resolved = bbProverSubpathMap[moduleName]
      if (resolved) {
        if (DEBUG) console.log(`[resolver:bb-prover-subpath] ${moduleName} -> ${resolved}`)
        return { type: "sourceFile", filePath: resolved }
      }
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

    // Handle TypeScript ESM pattern: .js imports that should resolve to .ts files
    // This is common in TS projects that use "type": "module"
    if (moduleName.endsWith(".js") && context.originModulePath) {
      const fs = require("fs")
      const tsModule = moduleName.slice(0, -3) + ".ts"
      const originDir = path.dirname(context.originModulePath)
      const candidatePath = path.resolve(originDir, tsModule)

      if (fs.existsSync(candidatePath)) {
        if (DEBUG) console.log(`[resolver:ts-esm] ${moduleName} -> ${candidatePath}`)
        return { type: "sourceFile", filePath: candidatePath }
      }
    }

    // Handle TypeScript path aliases (src/* in front-core and aztec-contracts)
    if (moduleName.startsWith("src/") && context.originModulePath) {
      const fs = require("fs")
      const origin = context.originModulePath

      // Check if we're in front-core or aztec-contracts
      let packageRoot = null
      if (origin.includes("/front-core/")) {
        packageRoot = path.resolve(__dirname, "../../../front-core")
      } else if (origin.includes("/aztec-contracts/")) {
        packageRoot = path.resolve(__dirname, "../../../aztec-contracts")
      }

      if (packageRoot) {
        const candidatePath = path.resolve(packageRoot, moduleName)
        // Try with various extensions
        const extensions = [".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx", "/index.js"]
        for (const ext of extensions) {
          const testPath = candidatePath + ext
          if (fs.existsSync(testPath)) {
            if (DEBUG) console.log(`[resolver:path-alias] ${moduleName} -> ${testPath}`)
            return { type: "sourceFile", filePath: testPath }
          }
        }
      }
    }

    // // Try forked foundation (MUST come before mobile node_modules to override @aztec/foundation imports)
    // const foundation = tryResolveFoundation(moduleName)
    // if (foundation) {
    //   if (DEBUG) console.log(`[resolver:foundation] ${moduleName} -> ${foundation.filePath}`)
    //   return foundation
    // }

    // // Try mobile forks (pxe, simulator, kv-store, bb-prover)
    // const mobile = tryResolveMobilePkg(moduleName)
    // if (mobile) {
    //   if (DEBUG) console.log(`[resolver:mobile] ${moduleName} -> ${mobile.filePath}`)
    //   return mobile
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

    // Handle transitive dependencies from parent workspace's .pnpm store
    // This is needed because pnpm only creates symlinks for direct dependencies
    if (context.originModulePath && !moduleName.startsWith(".") && !moduleName.startsWith("/")) {
      const fs = require("fs")
      const origin = context.originModulePath

      // Check if the import is from front-core, aztec-contracts, or mobile packages' built code
      const isFromFrontCore = origin.includes("/front-core/")
      const isFromAztecContracts = origin.includes("/aztec-contracts/")
      const isFromMobilePackage =
        origin.includes("/foundation/dest/") ||
        origin.includes("/pxe/dest/") ||
        origin.includes("/simulator/dest/") ||
        origin.includes("/kv-store/dest/") ||
        origin.includes("/bb-prover/dest/") ||
        origin.includes("/noirc_abi_rn/dest/") ||
        origin.includes("/acvm_rn_js/dest/") ||
        origin.includes("/bb-rn.js/dest/")

      if (isFromFrontCore || isFromAztecContracts || isFromMobilePackage) {
        // Try to find the package in .pnpm stores (mobile workspace, then root workspace)
        const pnpmStores = [
          path.resolve(__dirname, "../../node_modules/.pnpm"), // packages/mobile/node_modules/.pnpm
          path.resolve(__dirname, "../../../../node_modules/.pnpm"), // root workspace node_modules/.pnpm
        ]

        for (const pnpmStore of pnpmStores) {
          if (!fs.existsSync(pnpmStore)) continue

          try {
            // List all matching package directories in .pnpm store
            const pnpmDirs = fs.readdirSync(pnpmStore)
            const packageName = moduleName.split("/")[0].startsWith("@")
              ? moduleName.split("/").slice(0, 2).join("/")
              : moduleName.split("/")[0]

            // Find the package directory (e.g., ts-essentials@10.1.1_typescript@5.7.3)
            // Use case-insensitive matching for macOS case-sensitivity issues (e.g. hash.js vs Hash.js)
            const searchPattern = `${packageName.replace("/", "+")}@`.toLowerCase()
            const matchingDir = pnpmDirs.find((dir) => dir.toLowerCase().startsWith(searchPattern))

            if (matchingDir) {
              // Extract the actual package name from the directory
              // Examples:
              //   "hash.js@1.1.7" -> "hash.js"
              //   "@obsidion+bridge@0.10.5_typescript@5.7.3" -> "@obsidion/bridge"
              let actualPackageName
              if (matchingDir.startsWith("@")) {
                // Scoped package: @scope+name@version -> @scope/name
                const parts = matchingDir.split("@")
                // parts = ["", "scope+name", "version..."]
                actualPackageName = "@" + parts[1].replace("+", "/")
              } else {
                // Regular package: name@version -> name
                actualPackageName = matchingDir.split("@")[0]
              }

              const packagePath = path.join(
                pnpmStore,
                matchingDir,
                "node_modules",
                actualPackageName,
              )

              // Fallback to original packageName if actualPackageName path doesn't exist
              const finalPackagePath = fs.existsSync(packagePath)
                ? packagePath
                : path.join(pnpmStore, matchingDir, "node_modules", packageName)

              if (fs.existsSync(finalPackagePath)) {
                // Read package.json to find the main entry
                const pkgJsonPath = path.join(finalPackagePath, "package.json")
                const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"))

                // Determine the subpath (if any)
                const subpath = moduleName.slice(packageName.length + 1) || ""
                let resolvedPath

                if (subpath) {
                  // Handle subpath exports
                  if (pkgJson.exports) {
                    // Try exact match first
                    if (pkgJson.exports["./" + subpath]) {
                      const exportEntry = pkgJson.exports["./" + subpath]
                      const exportPath =
                        typeof exportEntry === "string"
                          ? exportEntry
                          : exportEntry.default || exportEntry.require
                      resolvedPath = path.join(finalPackagePath, exportPath)
                    } else if (pkgJson.exports["./*"]) {
                      // Try wildcard match: ./* pattern
                      const wildcardEntry = pkgJson.exports["./*"]
                      const wildcardPath =
                        typeof wildcardEntry === "string"
                          ? wildcardEntry
                          : wildcardEntry.default || wildcardEntry.require
                      // Replace * with the subpath (e.g., ./dist/exports/*.js -> ./dist/exports/internal.js)
                      const expandedPath = wildcardPath.replace("*", subpath)
                      resolvedPath = path.join(finalPackagePath, expandedPath)
                    } else {
                      resolvedPath = path.join(finalPackagePath, subpath)
                    }
                  } else {
                    resolvedPath = path.join(finalPackagePath, subpath)
                  }
                } else {
                  // Use main entry point
                  let mainEntry
                  if (pkgJson.module) {
                    mainEntry = pkgJson.module
                  } else if (pkgJson.main) {
                    mainEntry = pkgJson.main
                  } else if (pkgJson.exports) {
                    // Handle different export formats
                    if (typeof pkgJson.exports === "string") {
                      // Simple string: "exports": "./dest/index.js"
                      mainEntry = pkgJson.exports
                    } else if (pkgJson.exports["."]?.default) {
                      // Object with default: "exports": { ".": { "default": "./dist/index.js" } }
                      mainEntry = pkgJson.exports["."].default
                    } else if (pkgJson.exports["."]) {
                      // Object with string: "exports": { ".": "./dist/index.js" }
                      mainEntry = pkgJson.exports["."]
                    } else {
                      mainEntry = "index.js"
                    }
                  } else {
                    mainEntry = "index.js"
                  }
                  resolvedPath = path.join(finalPackagePath, mainEntry)
                }

                // Try different extensions and ensure we return a FILE, not a directory
                const extensions = ["", ".js", ".ts", ".tsx", ".jsx", "/index.js", "/index.ts"]
                for (const ext of extensions) {
                  const testPath = resolvedPath + ext
                  if (fs.existsSync(testPath)) {
                    const stats = fs.statSync(testPath)
                    if (stats.isFile()) {
                      if (DEBUG) console.log(`[resolver:pnpm-store] ${moduleName} -> ${testPath}`)
                      return { type: "sourceFile", filePath: testPath }
                    }
                  }
                }
              }
            }
          } catch (e) {
            // Silently fail and try next store
            if (DEBUG)
              console.log(
                `[resolver:pnpm-store] Failed to resolve ${moduleName} in ${pnpmStore}:`,
                e.message,
              )
          }
        }
      }
    }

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
