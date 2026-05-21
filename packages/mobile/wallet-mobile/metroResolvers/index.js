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
 * 1. Block irrelevant packages (backend, l1-bridge) - via blockList
 * 2. Handle special cases (ethers/utils) - via aliases
 * 3. Workspace package resolution (front-core, sdk symlinks)
 *
 * Note: Node.js polyfills/mocks are handled in metro.config.js extraNodeModules
 *
 * NOTE: The heavy lifting (forcing deps to use local packages) is done by
 * pnpm.overrides at install time. Metro just needs to find the actual files.
 */
const path = require("path")
// Debug flags (opt-in via env)
const DEBUG = process.env.METRO_RESOLVER_DEBUG === "1"
// Note: Node.js polyfills are now handled centrally in metro.config.js extraNodeModules

/**
 * Main resolver function
 *
 * Priority order:
 * 1. @obsidion packages - redirect to mobile wrapper packages
 * 2. Mobile workspace @aztec packages with subpaths (dynamic resolution)
 * 3. TypeScript ESM imports (.js -> .ts) - for sdk/front-core
 * 4. TypeScript path aliases (src/* in front-core and sdk)
 * 5. Default Metro resolver with universal fallback
 *
 * Note: Node.js polyfills (fs, net, crypto, etc.) are handled by metro.config.js
 * extraNodeModules - not by this custom resolver.
 *
 * Dynamic workspace resolution replaces ~200 lines of hardcoded subpath maps.
 * Universal fallback handles ALL resolution failures with sophisticated package.json
 * exports parsing (exact match, wildcards, conditionals) + .pnpm store searching
 * for transitive dependencies from front-core/sdk.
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
      // console.log("⏩ [ASSET DEBUG] Passing React Native module to default resolver")
      return defaultResolver(context, moduleName, platform)
    }

    // Force @reown/appkit-* packages to use pre-built CommonJS instead of raw
    // TypeScript source. These packages declare "react-native": "src/index.ts"
    // which Metro picks up, but Babel's ESM→CJS transform creates a getter-only
    // `default` property that a downstream transform tries to assign to, causing:
    //   TypeError: Cannot assign to property 'default' which has only a getter
    if (moduleName.startsWith("@reown/")) {
      const fs = require("fs")
      const parts = moduleName.split("/")
      const packageName = `${parts[0]}/${parts[1]}`
      const subpath = parts.slice(2).join("/")

      const searchPaths = [
        path.resolve(__dirname, "../node_modules"),
        path.resolve(__dirname, "../../node_modules"),
      ]

      // Also search .pnpm stores
      const pnpmDirs = [
        path.resolve(__dirname, "../../node_modules/.pnpm"),
        path.resolve(__dirname, "../../../../node_modules/.pnpm"),
      ]
      for (const pnpmDir of pnpmDirs) {
        if (fs.existsSync(pnpmDir)) {
          try {
            const pnpmPattern = packageName.replace("/", "+") + "@"
            const entries = fs.readdirSync(pnpmDir)
            for (const dir of entries) {
              if (dir.startsWith(pnpmPattern)) {
                searchPaths.push(path.join(pnpmDir, dir, "node_modules"))
              }
            }
          } catch {}
        }
      }

      for (const searchPath of searchPaths) {
        const packageDir = path.join(searchPath, packageName)
        const pkgJsonPath = path.join(packageDir, "package.json")
        if (fs.existsSync(pkgJsonPath)) {
          try {
            const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"))
            const mainEntry = pkgJson.main || "lib/commonjs/index.js"
            let resolvedPath
            if (subpath) {
              resolvedPath = path.join(packageDir, "lib/commonjs", subpath)
              const extensions = ["", ".js", "/index.js"]
              for (const ext of extensions) {
                const testPath = resolvedPath + ext
                if (fs.existsSync(testPath) && fs.statSync(testPath).isFile()) {
                  if (DEBUG) console.log(`[resolver:reown] ${moduleName} -> ${testPath}`)
                  return { type: "sourceFile", filePath: testPath }
                }
              }
            } else {
              resolvedPath = path.join(packageDir, mainEntry)
              if (fs.existsSync(resolvedPath)) {
                if (DEBUG) console.log(`[resolver:reown] ${moduleName} -> ${resolvedPath}`)
                return { type: "sourceFile", filePath: resolvedPath }
              }
            }
          } catch {}
        }
      }
    }

    // Handle @obsidion packages - redirect to source files via wrapper packages
    const obsidionPackages = {
      "@obsidion/front-core": "../../obsidion/front-core-mobile/src/index.ts",
      "@obsidion/sdk": "../../obsidion/sdk-mobile/src/index.ts",
      "@obsidion/contracts": "../../../contracts/src/index.ts",
      "@obsidion/front-core-impl": "../../../front-core/src/index.ts",
      "@obsidion/sdk-impl": "../../../sdk/src/index.ts",
      "@obsidion/l1-bridge-impl": "../../../l1-bridge/src/index.ts",
      // @obsidion/core subpath exports — leaf workspace package with no
      // mobile-specific override needed. Map both subpaths to source so
      // Metro doesn't fall through to the package.json exports map (dist/).
      "@obsidion/core/types": "../../../core/src/types/index.ts",
      "@obsidion/core/constants": "../../../core/src/constants/index.ts",
    }
    if (obsidionPackages[moduleName]) {
      const resolved = path.resolve(__dirname, obsidionPackages[moduleName])
      if (DEBUG) console.log(`[resolver:obsidion] ${moduleName} -> ${resolved}`)
      return { type: "sourceFile", filePath: resolved }
    }

    // `@crate-crypto/node-eth-kzg` ships per-arch `.node` native binaries
    // (`node-eth-kzg.darwin-arm64.node`, `…android-arm64.node`, etc.) that
    // Metro can't bundle for iOS. `@aztec/blob-lib`'s `kzg_context.js`
    // does a top-level import from it, so just *loading* the module
    // crashes the bundle. KZG / blob-DA code paths are L1/backend-only;
    // mobile pulls `@aztec/blob-lib` only for the `Poseidon2Sponge` /
    // `SpongeBlob` types referenced by `@oxide/oxide-lib/types.js`. Mock with
    // hard-fail-at-call-time semantics. See
    // mocks/crate-crypto-node-eth-kzg-mock.js.
    if (
      moduleName === "@crate-crypto/node-eth-kzg" ||
      moduleName.startsWith("@crate-crypto/node-eth-kzg/") ||
      moduleName.startsWith("@crate-crypto/node-eth-kzg-")
    ) {
      const mockPath = path.resolve(__dirname, "../mocks/crate-crypto-node-eth-kzg-mock.js")
      if (DEBUG) console.log(`[resolver:crate-crypto-kzg-mock] ${moduleName} -> ${mockPath}`)
      return { type: "sourceFile", filePath: mockPath }
    }

    // `@oxide/tee-attestation/*` is deploy-only — uses Node stdlib
    // (node:crypto, node:child_process, node:fs) that React Native does
    // not provide. It gets dragged into the mobile bundle only because
    // `@obsidion/l1-bridge`'s barrel re-exports `deploy.js` and SDK's
    // `xmtpCrypto.ts` imports an unrelated util from that barrel. Mock
    // it to a stub so module-level imports succeed at bundle time and
    // any accidental runtime call throws loudly. See
    // mocks/oxide-tee-attestation-mock.js for the rationale.
    if (moduleName.startsWith("@oxide/tee-attestation")) {
      const mockPath = path.resolve(__dirname, "../mocks/oxide-tee-attestation-mock.js")
      if (DEBUG) console.log(`[resolver:oxide-tee-attestation-mock] ${moduleName} -> ${mockPath}`)
      return { type: "sourceFile", filePath: mockPath }
    }

    // Handle @oxide/* packages — vendored under vendor/oxide/yarn-project/<pkg>/.
    // These are pure-TS vendor libs (no mobile-specific runtime, no aztec-version
    // forks needed at the package level — the existing pnpm.overrides on
    // @aztec/* take care of transitive aztec deps inside the oxide compiled
    // output). They don't need wrapper packages like sdk-mobile/front-core-mobile.
    //
    // The reason this custom resolver entry is needed at all: mobile's nested
    // pnpm workspace doesn't install @oxide/* in its own node_modules tree, and
    // Metro's resolver doesn't walk up to the root workspace's
    // packages/sdk/node_modules where the @oxide/* symlinks live. The package
    // exports field `{ "./*": "./dest/*" }` would work if Metro could find the
    // package — this maps it directly to the built dest/ files. The mapping is
    // declarative: any future @oxide/<pkg>/<subpath> import lands automatically.
    if (moduleName.startsWith("@oxide/")) {
      const fs = require("fs")
      const parts = moduleName.split("/")
      // @oxide/foo[/sub/path.js] -> packageName="foo", subpath="sub/path.js"
      const packageName = parts[1]
      const subpath = parts.slice(2).join("/")
      const vendorRoot = path.resolve(__dirname, "../../../../vendor/oxide/yarn-project")
      const packageDir = path.join(vendorRoot, packageName)
      if (fs.existsSync(packageDir)) {
        // No subpath → main entry from package.json (oxide pkgs don't ship a
        // top-level barrel today, so this is unlikely, but be defensive).
        const target = subpath
          ? path.join(packageDir, "dest", subpath)
          : path.join(packageDir, "dest", "index.js")
        const candidates = [target, target.replace(/\.js$/, ".js"), `${target}.js`]
        for (const candidate of candidates) {
          if (fs.existsSync(candidate)) {
            if (DEBUG) console.log(`[resolver:oxide] ${moduleName} -> ${candidate}`)
            return { type: "sourceFile", filePath: candidate }
          }
        }
        if (DEBUG)
          console.log(
            `[resolver:oxide] ${moduleName} → tried ${target} (and .js variants); not found`,
          )
      }
    }

    // Handle Node.js built-in subpath imports that extraNodeModules doesn't catch
    // Metro treats these as Node.js standard library, not as resolvable packages
    // Note: Base modules (fs, net, crypto) are handled by metro.config.js extraNodeModules
    // but subpath imports need custom resolver (especially for release builds resolving
    // from root workspace's .pnpm store)
    if (moduleName === "fs/promises") {
      const mockPath = path.resolve(__dirname, "../mocks/fs-mock.js")
      if (DEBUG) console.log(`[resolver:node-builtin] ${moduleName} -> ${mockPath}`)
      return { type: "sourceFile", filePath: mockPath }
    }

    // @aztec/bb-prover/* - mobile uses native prover, mock the WASM/Node.js prover
    if (moduleName.startsWith("@aztec/bb-prover/")) {
      const mockPath = path.resolve(__dirname, "../mocks/bb-prover-mock.js")
      if (DEBUG) console.log(`[resolver:bb-prover-mock] ${moduleName} -> ${mockPath}`)
      return { type: "sourceFile", filePath: mockPath }
    }

    // stream/promises - used by @aztec/bb.js CRS code (never used on mobile)
    if (moduleName === "stream/promises") {
      const mockPath = path.resolve(__dirname, "../mocks/stream-mock.js")
      if (DEBUG) console.log(`[resolver:node-builtin] ${moduleName} -> ${mockPath}`)
      return { type: "sourceFile", filePath: mockPath }
    }

    // util/types - used by @aztec/native in msgpack_channel.js
    // Must intercept here for release builds that resolve from root .pnpm store
    if (moduleName === "util/types") {
      const mockPath = path.resolve(__dirname, "../mocks/util-types-mock.js")
      if (DEBUG) console.log(`[resolver:node-builtin] ${moduleName} -> ${mockPath}`)
      return { type: "sourceFile", filePath: mockPath }
    }

    // Handle svelte/store - must be intercepted early to prevent Metro from
    // resolving svelte internals which use #client/constants (subpath imports)
    // that Metro doesn't support. Mocking svelte/store prevents this chain.
    if (moduleName === "svelte/store") {
      const mockPath = path.resolve(__dirname, "../mocks/svelte-store-mock.js")
      if (DEBUG) console.log(`[resolver:svelte] ${moduleName} -> ${mockPath}`)
      return { type: "sourceFile", filePath: mockPath }
    }

    // Strict-exports bypass: some upstream packages publish an `exports` map
    // that omits subpaths their own compiled CJS still requires (e.g. noble/hashes
    // self-importing "@noble/hashes/crypto", multiformats internals reaching
    // into "multiformats/cjs/src/basics"). Metro's strict exports check rejects
    // these requests and falls back to file resolution while emitting a noisy
    // WARN. Resolve the file directly here so the exports lookup is skipped.
    const strictExportsBypass = {
      "@noble/hashes/crypto": { pkg: "@noble/hashes", file: "crypto.js" },
      "@noble/hashes/crypto.js": { pkg: "@noble/hashes", file: "crypto.js" },
      // multiformats: uint8arrays does `require("multiformats/basics")`. Metro
      // resolves it via the exports map, then runs a post-resolution check
      // that flags the resolved file path because `./cjs/src/basics.js` isn't
      // itself a key in the exports map. Resolve to the file directly so the
      // post-resolution check never runs.
      "multiformats/basics": { pkg: "multiformats", file: "cjs/src/basics.js" },
      "multiformats/cjs/src/basics": { pkg: "multiformats", file: "cjs/src/basics.js" },
      "multiformats/cjs/src/basics.js": { pkg: "multiformats", file: "cjs/src/basics.js" },
    }
    const bypass = strictExportsBypass[moduleName]
    if (bypass) {
      const fs = require("fs")
      const searchPaths = [
        path.resolve(__dirname, "../node_modules"),
        path.resolve(__dirname, "../../node_modules"),
      ]
      const pnpmDirs = [
        path.resolve(__dirname, "../../node_modules/.pnpm"),
        path.resolve(__dirname, "../../../../node_modules/.pnpm"),
      ]
      for (const pnpmDir of pnpmDirs) {
        if (fs.existsSync(pnpmDir)) {
          try {
            const pattern = bypass.pkg.replace("/", "+") + "@"
            for (const dir of fs.readdirSync(pnpmDir)) {
              if (dir.startsWith(pattern)) {
                searchPaths.push(path.join(pnpmDir, dir, "node_modules"))
              }
            }
          } catch {}
        }
      }
      for (const sp of searchPaths) {
        const candidate = path.join(sp, bypass.pkg, bypass.file)
        if (fs.existsSync(candidate)) {
          if (DEBUG) console.log(`[resolver:strict-exports-bypass] ${moduleName} -> ${candidate}`)
          return { type: "sourceFile", filePath: candidate }
        }
      }
    }

    // Handle mobile workspace @aztec packages with subpaths (dynamic resolution)
    // These are our forked packages in packages/mobile/aztec/*
    // Example: @aztec/foundation/fields -> ../aztec/foundation/dest/fields/index.js
    const workspacePackages = [
      "@aztec/foundation",
      "@aztec/simulator",
      // NOTE: @aztec/kv-store and @aztec/bb-prover are NOT forked.
      // We use @obsidion/aztec-sqlite-store and @obsidion/aztec-react-native-prover instead.
      // NOTE: @aztec/pxe is no longer forked — resolves directly via npm pin.
    ]
    for (const pkg of workspacePackages) {
      if (moduleName.startsWith(pkg + "/")) {
        const fs = require("fs")
        const subpath = moduleName.slice(pkg.length + 1) // Remove "@aztec/foundation/" to get "fields"
        const pkgDir = pkg.split("/")[1] // "foundation" from "@aztec/foundation"
        const basePath = path.resolve(__dirname, `../../aztec/${pkgDir}/dest/${subpath}`)

        // Try direct path and index.js
        const candidates = [basePath + ".js", basePath + "/index.js"]
        for (const candidate of candidates) {
          if (fs.existsSync(candidate)) {
            if (DEBUG) console.log(`[resolver:workspace-subpath] ${moduleName} -> ${candidate}`)
            return { type: "sourceFile", filePath: candidate }
          }
        }
      }
    }

    // Force @aztec/aztec.js and @aztec/stdlib subpaths to resolve from mobile workspace
    // Without this, imports from @aztec/noir-contracts.js (root pnpm store) resolve
    // these to the root copy, whose transitive dependencies fail in React Native.
    const mobileNodeModulesPackages = ["@aztec/aztec.js", "@aztec/stdlib"]
    for (const pkg of mobileNodeModulesPackages) {
      if (moduleName === pkg || moduleName.startsWith(pkg + "/")) {
        const fs = require("fs")
        const pkgDir = path.resolve(__dirname, `../node_modules/${pkg}`)
        const pkgJsonPath = path.resolve(pkgDir, "package.json")
        if (fs.existsSync(pkgJsonPath)) {
          const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"))
          const subpath = moduleName === pkg ? "." : "./" + moduleName.slice(pkg.length + 1)
          if (pkgJson.exports && pkgJson.exports[subpath]) {
            const exportEntry = pkgJson.exports[subpath]
            const exportPath =
              typeof exportEntry === "string"
                ? exportEntry
                : exportEntry.default || exportEntry.require || exportEntry.import
            if (exportPath) {
              const resolved = path.resolve(pkgDir, exportPath)
              if (fs.existsSync(resolved)) {
                if (DEBUG)
                  console.log(`[resolver:mobile-node-modules] ${moduleName} -> ${resolved}`)
                return { type: "sourceFile", filePath: resolved }
              }
            }
          }
        }
      }
    }

    // Handle TypeScript ESM pattern: .js imports that should resolve to .ts files
    // This is common in TS projects that use "type": "module"
    // Example: import './artifacts/index.js' -> ./artifacts/index.ts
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

    // Handle TypeScript path aliases (src/* in front-core and sdk)
    if (moduleName.startsWith("src/") && context.originModulePath) {
      const fs = require("fs")
      const origin = context.originModulePath

      // Check if we're in front-core or sdk
      let packageRoot = null
      if (origin.includes("/front-core/")) {
        packageRoot = path.resolve(__dirname, "../../../front-core")
      } else if (origin.includes("/sdk/")) {
        packageRoot = path.resolve(__dirname, "../../../sdk")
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
      // If default resolution fails, try .pnpm store search
      // Handles both main imports (ts-essentials) and subpath imports (@noble/hashes/sha256)
      // Skip relative imports (./file) and React Native core modules
      if (
        !moduleName.startsWith(".") &&
        !moduleName.startsWith("/") &&
        moduleName !== "react" &&
        moduleName !== "react-native" &&
        !moduleName.startsWith("react/") &&
        !moduleName.startsWith("react-native/")
      ) {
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

          // Try to resolve package location in multiple places:
          // 1. Regular node_modules (hoisted packages)
          // 2. .pnpm structure (pnpm nested packages in both mobile and root workspaces)
          const searchPaths = [
            // Regular hoisted packages
            path.resolve(__dirname, "../../node_modules"),
            path.resolve(__dirname, "../node_modules"),
          ]

          // Search in .pnpm structure for packages with missing exports or transitive deps
          // Check both mobile workspace and root workspace .pnpm stores
          const pnpmDirs = [
            path.resolve(__dirname, "../../node_modules/.pnpm"), // mobile workspace
            path.resolve(__dirname, "../../../../node_modules/.pnpm"), // root workspace
          ]

          for (const pnpmDir of pnpmDirs) {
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
          }

          for (const searchPath of searchPaths) {
            const packageDir = path.join(searchPath, packageName)
            if (fs.existsSync(packageDir)) {
              const pkgJsonPath = path.join(packageDir, "package.json")
              if (fs.existsSync(pkgJsonPath)) {
                try {
                  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"))
                  let resolvedPath

                  if (subpath) {
                    // Subpath import: @noble/hashes/sha256, @aztec/foundation/abi
                    // Try package.json exports first (for proper export configurations)
                    if (pkgJson.exports) {
                      // Try exact match: exports["./sha256"]
                      if (pkgJson.exports["./" + subpath]) {
                        const exportEntry = pkgJson.exports["./" + subpath]
                        const exportPath =
                          typeof exportEntry === "string"
                            ? exportEntry
                            : exportEntry.default || exportEntry.require || exportEntry.import
                        resolvedPath = path.join(packageDir, exportPath)
                      }
                      // Try wildcard match: exports["./*"] = "./dist/*.js"
                      else if (pkgJson.exports["./*"]) {
                        const wildcardEntry = pkgJson.exports["./*"]
                        const wildcardPath =
                          typeof wildcardEntry === "string"
                            ? wildcardEntry
                            : wildcardEntry.default || wildcardEntry.require || wildcardEntry.import
                        // Replace * with subpath
                        const expandedPath = wildcardPath.replace("*", subpath)
                        resolvedPath = path.join(packageDir, expandedPath)
                      }
                    }

                    // If no exports match, try direct file path
                    if (!resolvedPath) {
                      resolvedPath = path.join(packageDir, subpath)
                    }

                    // Try extensions on resolved path
                    const extensions = [
                      "",
                      ".js",
                      ".ts",
                      ".jsx",
                      ".tsx",
                      ".json",
                      "/index.js",
                      "/index.ts",
                    ]
                    for (const ext of extensions) {
                      const testPath = resolvedPath + ext
                      if (fs.existsSync(testPath) && fs.statSync(testPath).isFile()) {
                        if (DEBUG) {
                          console.log(`[resolver:pnpm-fallback] ${moduleName} -> ${testPath}`)
                        }
                        return { type: "sourceFile", filePath: testPath }
                      }
                    }
                  } else {
                    // Main import: ts-essentials, @obsidion/bridge
                    // Try exports field first
                    if (pkgJson.exports) {
                      if (typeof pkgJson.exports === "string") {
                        // Simple: "exports": "./dist/index.js"
                        resolvedPath = path.join(packageDir, pkgJson.exports)
                      } else if (pkgJson.exports["."]?.default) {
                        // Object with default: "exports": { ".": { "default": "./dist/index.js" } }
                        resolvedPath = path.join(packageDir, pkgJson.exports["."].default)
                      } else if (typeof pkgJson.exports["."] === "string") {
                        // Object with string: "exports": { ".": "./dist/index.js" }
                        resolvedPath = path.join(packageDir, pkgJson.exports["."])
                      }
                    }

                    // Fallback to module/main fields
                    if (!resolvedPath) {
                      const mainEntry = pkgJson.module || pkgJson.main || "index.js"
                      resolvedPath = path.join(packageDir, mainEntry)
                    }

                    // Try extensions on resolved path
                    const extensions = ["", ".js", ".ts", "/index.js", "/index.ts"]
                    for (const ext of extensions) {
                      const testPath = resolvedPath + ext
                      if (fs.existsSync(testPath) && fs.statSync(testPath).isFile()) {
                        if (DEBUG) {
                          console.log(`[resolver:pnpm-fallback] ${moduleName} -> ${testPath}`)
                        }
                        return { type: "sourceFile", filePath: testPath }
                      }
                    }
                  }
                } catch (e) {
                  // JSON parse error, skip to next search path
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
