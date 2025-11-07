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
 *         "@aztec/bb-prover": "workspace:*",
 *         "@aztec/noir-acvm_js": "workspace:*",
 *         "@aztec/noir-noirc_abi": "workspace:*",
 *         "@aztec/bb.js": "workspace:*",
 *         "@obsidion/front-core": "workspace:*",
 *         "@obsidion/sdk": "workspace:*"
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

const { tryResolveNodePolyfill } = require("./nodePolyfills")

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
    if (
      moduleName === "react" ||
      moduleName === "react-native" ||
      moduleName.startsWith("react/") ||
      moduleName.startsWith("react-native/") ||
      moduleName.startsWith("@react-native/") ||
      moduleName.startsWith("@react-native-community/")
    ) {
      return defaultResolver(context, moduleName, platform)
    }

    // Handle @obsidion packages - redirect to source files via wrapper packages
    if (moduleName === "@obsidion/front-core") {
      const resolved = path.resolve(__dirname, "../../obsidion/front-core-mobile/src/index.ts")
      if (DEBUG) console.log(`[resolver:obsidion] ${moduleName} -> ${resolved}`)
      return { type: "sourceFile", filePath: resolved }
    }
    if (moduleName === "@obsidion/sdk") {
      const resolved = path.resolve(__dirname, "../../obsidion/aztec-contracts-mobile/src/index.ts")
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

    // Fallback to default resolver with automatic exports fallback
    // This handles packages with proper exports (like @aztec/stdlib/abi) AND
    // packages without proper exports (like @noble/hashes/sha256)
    try {
      const defaultResolution = defaultResolver(context, moduleName, platform)
      if (DEBUG && defaultResolution && defaultResolution.filePath) {
        console.log(
          `[resolver:default] ${moduleName} -> ${defaultResolution.filePath} (from ${context.originModulePath})`,
        )
      }
      return defaultResolution
    } catch (error) {
      // If exports-based resolution fails, try direct file resolution for subpath imports
      // This is a universal fallback that works for any package with missing exports config
      if (moduleName.includes("/") && !moduleName.startsWith(".") && !moduleName.startsWith("/")) {
        const fs = require("fs")

        // Try to find package in node_modules and resolve directly to file
        try {
          // For scoped packages: @scope/package/subpath
          // For regular packages: package/subpath
          const parts = moduleName.split("/")
          let packageName, subpath

          if (moduleName.startsWith("@")) {
            packageName = `${parts[0]}/${parts[1]}`
            subpath = parts.slice(2).join("/")
          } else {
            packageName = parts[0]
            subpath = parts.slice(1).join("/")
          }

          if (subpath) {
            // Try to resolve package location in multiple places:
            // 1. Regular node_modules (hoisted packages)
            // 2. .pnpm structure (pnpm nested packages)
            const searchPaths = [
              // Regular hoisted packages
              path.resolve(__dirname, "../../node_modules"),
              path.resolve(__dirname, "../node_modules"),
            ]

            // Also search in .pnpm structure for packages with missing exports
            const pnpmDir = path.resolve(__dirname, "../../node_modules/.pnpm")
            if (fs.existsSync(pnpmDir)) {
              try {
                const pnpmEntries = fs.readdirSync(pnpmDir)
                // Convert package name to pnpm directory format
                // @noble/hashes -> @noble+hashes@
                const pnpmPattern = packageName.replace("/", "+") + "@"
                const matchingDirs = pnpmEntries.filter((dir) => dir.startsWith(pnpmPattern))

                for (const dir of matchingDirs) {
                  // Add the nested node_modules location inside .pnpm
                  searchPaths.push(path.join(pnpmDir, dir, "node_modules"))
                }
              } catch (e) {
                // Ignore errors reading .pnpm directory
              }
            }

            for (const searchPath of searchPaths) {
              const packageDir = path.join(searchPath, packageName)
              if (fs.existsSync(packageDir)) {
                // Try common file extensions
                const extensions = [".js", ".ts", ".jsx", ".tsx", ".json", "/index.js", "/index.ts"]
                for (const ext of extensions) {
                  const filePath = path.join(packageDir, subpath + ext)
                  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
                    if (DEBUG) {
                      console.log(
                        `[resolver:exports-fallback] ${moduleName} -> ${filePath} (exports failed, using direct resolution)`,
                      )
                    }
                    return { type: "sourceFile", filePath }
                  }
                }
              }
            }
          }
        } catch (fallbackError) {
          if (DEBUG) {
            console.log(
              `[resolver:exports-fallback] Failed for ${moduleName}:`,
              fallbackError.message,
            )
          }
        }
      }

      // Re-throw original error if fallback didn't work
      throw error
    }
  }
}

module.exports = { createCustomResolver }
