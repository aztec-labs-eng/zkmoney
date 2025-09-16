const { getDefaultConfig } = require("expo/metro-config")
const { withNativeWind } = require("nativewind/metro")
const path = require("path")

const config = getDefaultConfig(__dirname)

// Silence circular dependency warnings
const silenceCircularWarnings = () => {
  // Override console.warn
  const originalWarn = console.warn
  console.warn = (...args) => {
    const message = args.join(" ")
    if (message.includes("Require cycle:") || message.includes("require cycles are allowed")) {
      return // Suppress circular dependency warnings
    }
    originalWarn.apply(console, args)
  }

  // Override console.log for Metro's internal logging
  const originalLog = console.log
  console.log = (...args) => {
    const message = args.join(" ")
    if (message.includes("Require cycle:") || message.includes("require cycles are allowed")) {
      return // Suppress circular dependency warnings
    }
    originalLog.apply(console, args)
  }

  // Override console.error for Metro's error logging
  const originalError = console.error
  console.error = (...args) => {
    const message = args.join(" ")
    if (message.includes("Require cycle:") || message.includes("require cycles are allowed")) {
      return // Suppress circular dependency warnings
    }
    originalError.apply(console, args)
  }
}

// Apply the silencing immediately
silenceCircularWarnings()

// Custom Metro transformer to suppress warnings
config.transformer = {
  ...config.transformer,
  minifierConfig: {
    ...config.transformer?.minifierConfig,
    // Suppress warnings during minification
    warnings: false,
  },
  // Inject warning suppression at the top of every bundle
  getTransformOptions: async () => ({
    transform: {
      experimentalImportSupport: false,
      inlineRequires: false,
    },
  }),
}

// Add custom serializer to suppress warnings
const originalCreateModuleIdFactory = config.serializer?.createModuleIdFactory
config.serializer = {
  ...config.serializer,
  createModuleIdFactory: originalCreateModuleIdFactory || (() => (path) => path),
  processModuleFilter: (module) => {
    // Don't log warnings for modules with circular dependencies
    if (module.path && module.dependencies) {
      return true
    }
    return true
  },
}

// Configure resolver for better ES module handling
config.resolver.alias = {
  ...(config.resolver.alias || {}),
  // Fix ethers v6 compatibility - ethers/utils was moved to ethers in v6
  "ethers/utils": "ethers",
}

// Add support for ES modules
config.resolver.sourceExts = [...(config.resolver.sourceExts || []), "mjs"]

config.resolver.extraNodeModules = {
  util: require.resolve("util/"), // note the trailing slash -> browser entry
  buffer: require.resolve("buffer/"),
  process: require.resolve("process/browser"),
  path: require.resolve("path-browserify"),
  fs: require.resolve("./mocks/fs-mock.js"),
  crypto: require.resolve("./mocks/crypto-mock.js"),
}

// Custom resolver to handle SVG files and problematic imports
config.resolver.resolveRequest = (context, moduleName, platform) => {
  // Debug logging for all @aztec modules
  if (moduleName.startsWith("@aztec/")) {
    // console.log(`🔍 Attempting to resolve: ${moduleName}`)
  }

  // // PRIORITY: Mock problematic Aztec contract artifacts that cause class inheritance errors
  // const problematicModules = [
  //   "slashing_proposer",
  //   "rollup",
  //   "registry",
  //   "l1-contracts",
  //   "protocol-contracts",
  // ]

  // if (problematicModules.some((mod) => moduleName.includes(mod))) {
  //   console.log(`🔄 Mocking problematic module: ${moduleName}`)
  //   return {
  //     filePath: path.resolve(__dirname, "mocks/aztec-contract-mock.js"),
  //     type: "sourceFile",
  //   }
  // }

  // PRIORITY: Redirect ALL @aztec/foundation imports to our forked version
  // This handles imports from front-core, aztec-contracts, and anywhere else
  if (moduleName.startsWith("@aztec/foundation")) {
    const foundationPath = path.resolve(__dirname, "foundation")

    try {
      // Handle base package import (@aztec/foundation)
      if (moduleName === "@aztec/foundation") {
        const mainFile = path.join(foundationPath, "dest/index.js")
        if (require("fs").existsSync(mainFile)) {
          // console.log(`🔄 Redirecting ${moduleName} to forked foundation: ${mainFile}`)
          return {
            filePath: mainFile,
            type: "sourceFile",
          }
        }
      }

      // Handle sub-path imports (@aztec/foundation/crypto, @aztec/foundation/fields, etc.)
      if (moduleName.includes("/") && moduleName !== "@aztec/foundation") {
        const packageJsonPath = path.join(foundationPath, "package.json")
        if (require("fs").existsSync(packageJsonPath)) {
          const packageJson = require(packageJsonPath)

          // Extract the sub-path correctly
          const subPath = moduleName.replace("@aztec/foundation", "")
          const exportKey = `.${subPath}` // Add the dot prefix

          // console.log(`🔍 Looking for export key: ${exportKey} in forked foundation`)

          // Check if the export exists in our forked foundation
          if (packageJson.exports && packageJson.exports[exportKey]) {
            const targetPath = packageJson.exports[exportKey]
            const resolvedPath = path.join(foundationPath, targetPath)

            if (require("fs").existsSync(resolvedPath)) {
              // console.log(`🔄 Redirecting ${moduleName} to forked foundation: ${resolvedPath}`)
              return {
                filePath: resolvedPath,
                type: "sourceFile",
              }
            } else {
              console.log(`❌ Forked foundation file not found: ${resolvedPath}`)
            }
          } else {
            console.log(`❌ Export key ${exportKey} not found in forked foundation`)
            console.log(`Available exports:`, Object.keys(packageJson.exports || {}))
          }
        }
      }
    } catch (error) {
      console.log(`❌ Failed to resolve ${moduleName} to forked foundation:`, error.message)
    }

    // If we can't resolve to forked foundation, fall through to original resolution
    // This ensures we don't break anything if the forked foundation is incomplete
  }

  if (moduleName === "@aztec/pxe/client/lazy") {
    // console.log(`🔄 Mocking @aztec/pxe/client/lazy for React Native compatibility`)
    return {
      filePath: path.resolve(__dirname, "mocks/@aztec/pxe/client/lazy.js"),
      type: "sourceFile",
    }
  }

  if (moduleName === "@aztec/bb.js") {
    return {
      filePath: path.resolve(__dirname, "mocks/@aztec/bb.js/index.ts"),
      type: "sourceFile",
    }
  }

  // // Mock @aztec/noir-protocol-circuits-types to avoid WASM dependencies
  // if (moduleName === "@aztec/noir-protocol-circuits-types") {
  //   return {
  //     filePath: path.resolve(__dirname, "mocks/@aztec/noir-protocol-circuits-types.ts"),
  //     type: "sourceFile",
  //   }
  // }

  // Mock @aztec/noir-acvm_js to avoid WASM dependencies
  if (moduleName === "@aztec/noir-acvm_js") {
    return {
      filePath: path.resolve(__dirname, "mocks/@aztec/noir-acvm_js.ts"),
      type: "sourceFile",
    }
  }

  // Mock @aztec/noir-noirc_abi to avoid WASM dependencies
  if (moduleName === "@aztec/noir-noirc_abi") {
    return {
      filePath: path.resolve(__dirname, "mocks/@aztec/noir-noirc_abi.ts"),
      type: "sourceFile",
    }
  }

  // PRIORITY: Mock @zkpassport/sdk to avoid @aztec/bb.js dependency
  if (moduleName === "@zkpassport/sdk") {
    // console.log(`🔄 Mocking @zkpassport/sdk for React Native compatibility`)
    return {
      filePath: path.resolve(__dirname, "mocks/@zkpassport/sdk.ts"),
      type: "sourceFile",
    }
  }

  // Handle .js extensions in TypeScript files within our mocks
  if (
    (moduleName.endsWith(".js") &&
      context.originModulePath &&
      context.originModulePath.includes("mocks/@zkpassport/sdk")) ||
    context.originModulePath.includes("mocks/@aztec/bb.js")
  ) {
    const tsModuleName = moduleName.replace(/\.js$/, ".ts")
    const jsModuleName = moduleName.replace(/\.js$/, "")

    // Try to resolve as TypeScript file first
    try {
      const tsResult = context.resolveRequest(context, tsModuleName, platform)
      if (tsResult) {
        // console.log(`🔄 Resolved ${moduleName} -> ${tsModuleName}`)
        return tsResult
      }
    } catch (e) {
      // If .ts doesn't work, try without extension (will pick up index.ts)
      try {
        const indexResult = context.resolveRequest(context, jsModuleName, platform)
        if (indexResult) {
          //   console.log(`🔄 Resolved ${moduleName} -> ${jsModuleName} (index)`)
          return indexResult
        }
      } catch (e2) {
        // Continue to other resolvers
      }
    }
  }

  // Handle ethers v6 compatibility - ethers/utils was moved to ethers in v6
  if (moduleName === "ethers/utils") {
    // console.log(`🔄 Mocking ethers/utils for React Native compatibility`)
    return {
      filePath: path.resolve(__dirname, "mocks/ethers-utils-mock.js"),
      type: "sourceFile",
    }
  }

  // Handle svelte/store - not compatible with React Native
  if (moduleName === "svelte/store") {
    // console.log(`🔄 Mocking svelte/store for React Native compatibility`)
    return {
      filePath: path.resolve(__dirname, "mocks/svelte-store-mock.js"),
      type: "sourceFile",
    }
  }

  // Handle SVG imports by returning our mock file
  if (moduleName.includes(".svg")) {
    return {
      filePath: path.resolve(__dirname, "svg-mock.js"),
      type: "sourceFile",
    }
  }

  // Handle problematic dynamic imports from aztec-contracts utils
  if (moduleName.includes("contractService/utils") && true) {
    // Return a mock or alternative implementation for web
    return {
      filePath: path.resolve(__dirname, "utils-mock.js"),
      type: "sourceFile",
    }
  }

  // Handle ALL @aztec packages - resolve them all from aztec-contracts
  if (moduleName.startsWith("@aztec/")) {
    const aztecContractsPath = path.resolve(__dirname, "../aztec-contracts/node_modules")

    // For sub-path imports like @aztec/foundation/fields, we need to resolve the base package first
    const basePackageName = moduleName.split("/").slice(0, 2).join("/") // @aztec/foundation
    const packagePath = path.join(aztecContractsPath, basePackageName)

    try {
      const packageJsonPath = path.join(packagePath, "package.json")
      if (require("fs").existsSync(packageJsonPath)) {
        const packageJson = require(packageJsonPath)

        // Handle packages with exports field (like @aztec/foundation/fields)
        if (moduleName.includes("/") && moduleName !== basePackageName && packageJson.exports) {
          // Extract the sub-path correctly
          const subPath = moduleName.replace(basePackageName, "")
          const exportKey = `.${subPath}` // Add the dot prefix

          //   console.log(`🔍 Looking for export key: ${exportKey} in ${basePackageName}`)

          // First try exact match
          if (packageJson.exports[exportKey]) {
            const mainFile = path.join(packagePath, packageJson.exports[exportKey])
            if (require("fs").existsSync(mainFile)) {
              //   console.log(`✅ Resolved ${moduleName} from ${mainFile}`)
              return {
                filePath: mainFile,
                type: "sourceFile",
              }
            } else {
              console.log(`❌ File not found: ${mainFile}`)
            }
          } else {
            // Try glob patterns like "./*" or "./artifacts/*" or "./*/lazy"
            const exports = packageJson.exports
            let resolved = false

            for (const [pattern, targetPath] of Object.entries(exports)) {
              if (pattern.includes("*")) {
                // console.log(`🔍 Trying pattern ${pattern} for ${exportKey}`)

                // Handle different glob patterns
                if (pattern === "./*") {
                  // Simple ./* pattern
                  const patternPrefix = pattern.slice(0, -1) // Remove the *
                  if (exportKey.startsWith(patternPrefix)) {
                    const relativePath = exportKey.replace(patternPrefix, "")
                    let fullTargetPath

                    if (targetPath.endsWith("*.js")) {
                      fullTargetPath = targetPath.replace("*", relativePath)
                    } else if (targetPath.includes("*")) {
                      fullTargetPath = targetPath.replace("*", relativePath)
                    } else {
                      fullTargetPath = targetPath + relativePath
                    }

                    // console.log(`✅ Pattern match: ${pattern} -> ${fullTargetPath}`)
                    const resolvedPath = path.resolve(packagePath, fullTargetPath)
                    if (require("fs").existsSync(resolvedPath)) {
                      //   console.log(
                      //     `✅ Resolved ${moduleName} from ${resolvedPath} (via pattern ${pattern} -> ${targetPath})`,
                      //   )
                      return { filePath: resolvedPath, type: "sourceFile" }
                    }
                  }
                } else if (pattern.includes("/*/")) {
                  // Handle patterns like "./*/lazy"
                  const parts = pattern.split("*")
                  const prefix = parts[0] // "./"
                  const suffix = parts[1] // "/lazy"

                  if (exportKey.startsWith(prefix) && exportKey.endsWith(suffix)) {
                    const middlePart = exportKey.slice(prefix.length, -suffix.length) // "auth-registry"
                    const fullTargetPath = targetPath.replace("*", middlePart)

                    // console.log(
                    //   `✅ Pattern match: ${pattern} -> ${fullTargetPath} (middle: ${middlePart})`,
                    // )
                    const resolvedPath = path.resolve(packagePath, fullTargetPath)
                    if (require("fs").existsSync(resolvedPath)) {
                      //   console.log(
                      //     `✅ Resolved ${moduleName} from ${resolvedPath} (via pattern ${pattern} -> ${targetPath})`,
                      //   )
                      return { filePath: resolvedPath, type: "sourceFile" }
                    }
                  }
                } else if (pattern.endsWith("/*")) {
                  // Handle patterns like "./artifacts/*"
                  const patternPrefix = pattern.slice(0, -1) // Remove the *
                  if (exportKey.startsWith(patternPrefix)) {
                    const relativePath = exportKey.replace(patternPrefix, "")
                    let fullTargetPath

                    if (targetPath.endsWith("*.js")) {
                      fullTargetPath = targetPath.replace("*", relativePath)
                    } else if (targetPath.includes("*")) {
                      fullTargetPath = targetPath.replace("*", relativePath)
                    } else {
                      fullTargetPath = targetPath + relativePath
                    }

                    // console.log(`✅ Pattern match: ${pattern} -> ${fullTargetPath}`)
                    const resolvedPath = path.resolve(packagePath, fullTargetPath)
                    if (require("fs").existsSync(resolvedPath)) {
                      //   console.log(
                      //     `✅ Resolved ${moduleName} from ${resolvedPath} (via pattern ${pattern} -> ${targetPath})`,
                      //   )
                      return { filePath: resolvedPath, type: "sourceFile" }
                    }
                  }
                }
              }
            }

            if (!resolved) {
              console.log(`❌ Export key ${exportKey} not found in ${basePackageName}`)
              console.log(`Available exports:`, Object.keys(packageJson.exports))
            }
          }
        }

        // Handle main package exports (like @aztec/aztec.js)
        if (moduleName === basePackageName && packageJson.exports && packageJson.exports["."]) {
          const mainFile = path.join(packagePath, packageJson.exports["."])
          if (require("fs").existsSync(mainFile)) {
            // console.log(`✅ Resolved ${moduleName} from ${mainFile}`)
            return {
              filePath: mainFile,
              type: "sourceFile",
            }
          }
        }

        // Fallback to main field
        if (moduleName === basePackageName && packageJson.main) {
          const mainFile = path.join(packagePath, packageJson.main)
          if (require("fs").existsSync(mainFile)) {
            // console.log(`✅ Resolved ${moduleName} from ${mainFile}`)
            return {
              filePath: mainFile,
              type: "sourceFile",
            }
          }
        }
      } else {
        console.log(`❌ Package.json not found at: ${packageJsonPath}`)
      }
    } catch (error) {
      console.log(`❌ Failed to resolve ${moduleName}:`, error.message)
    }
  }

  // Handle @nemi-fi packages - resolve them from front-core
  if (moduleName.startsWith("@nemi-fi/")) {
    const frontCorePath = path.resolve(__dirname, "../front-core/node_modules")

    // For sub-path imports like @nemi-fi/wallet-sdk/internal
    const basePackageName = moduleName.split("/").slice(0, 2).join("/") // @nemi-fi/wallet-sdk
    const packagePath = path.join(frontCorePath, basePackageName)

    try {
      const packageJsonPath = path.join(packagePath, "package.json")
      if (require("fs").existsSync(packageJsonPath)) {
        const packageJson = require(packageJsonPath)

        // Handle packages with exports field (like @nemi-fi/wallet-sdk/internal)
        if (moduleName.includes("/") && moduleName !== basePackageName && packageJson.exports) {
          // Extract the sub-path correctly
          const subPath = moduleName.replace(basePackageName, "")
          const exportKey = `.${subPath}` // Add the dot prefix

          //   console.log(`🔍 Looking for export key: ${exportKey} in ${basePackageName}`)

          // First try exact match
          if (packageJson.exports[exportKey]) {
            let targetPath = packageJson.exports[exportKey]

            // Handle complex export objects like { "default": "./dist/exports/*.js" }
            if (typeof targetPath === "object" && targetPath.default) {
              targetPath = targetPath.default
            }

            const mainFile = path.join(packagePath, targetPath)
            if (require("fs").existsSync(mainFile)) {
              //   console.log(`✅ Resolved ${moduleName} from ${mainFile}`)
              return {
                filePath: mainFile,
                type: "sourceFile",
              }
            } else {
              //   console.log(`❌ File not found: ${mainFile}`)
            }
          } else {
            // Try glob patterns like "./*"
            const exports = packageJson.exports
            let resolved = false

            for (const [pattern, targetPath] of Object.entries(exports)) {
              if (pattern.endsWith("/*")) {
                const patternPrefix = pattern.slice(0, -1) // Remove the *
                if (exportKey.startsWith(patternPrefix)) {
                  // Handle target patterns like "./dist/exports/*.js"
                  const relativePath = exportKey.replace(patternPrefix, "")

                  // Handle complex export objects
                  let actualTargetPath = targetPath
                  if (typeof targetPath === "object" && targetPath.default) {
                    actualTargetPath = targetPath.default
                  }

                  let fullTargetPath
                  if (actualTargetPath.endsWith("*.js")) {
                    // Replace *.js with the actual filename + .js
                    const targetPrefix = actualTargetPath.slice(0, -4) // Remove "*.js"
                    fullTargetPath = targetPrefix + relativePath + ".js"
                  } else if (actualTargetPath.endsWith("*")) {
                    // Simple wildcard replacement
                    const targetPrefix = actualTargetPath.slice(0, -1) // Remove the *
                    fullTargetPath = targetPrefix + relativePath
                  } else {
                    // Fallback
                    fullTargetPath = actualTargetPath.replace("*", relativePath)
                  }

                  const mainFile = path.join(packagePath, fullTargetPath)

                  if (require("fs").existsSync(mainFile)) {
                    // console.log(
                    //   `✅ Resolved ${moduleName} from ${mainFile} (via pattern ${pattern} -> ${actualTargetPath})`,
                    // )
                    resolved = true
                    return {
                      filePath: mainFile,
                      type: "sourceFile",
                    }
                  }
                }
              }
            }

            if (!resolved) {
              console.log(`❌ Export key ${exportKey} not found in ${basePackageName}`)
              console.log(`Available exports:`, Object.keys(packageJson.exports))
            }
          }
        }

        // Handle main package exports (like @nemi-fi/wallet-sdk)
        if (moduleName === basePackageName && packageJson.exports && packageJson.exports["."]) {
          let targetPath = packageJson.exports["."]

          // Handle complex export objects
          if (typeof targetPath === "object" && targetPath.default) {
            targetPath = targetPath.default
          }

          const mainFile = path.join(packagePath, targetPath)
          if (require("fs").existsSync(mainFile)) {
            // console.log(`✅ Resolved ${moduleName} from ${mainFile}`)
            return {
              filePath: mainFile,
              type: "sourceFile",
            }
          }
        }
      } else {
        console.log(`❌ Package.json not found at: ${packageJsonPath}`)
      }
    } catch (error) {
      console.log(`❌ Failed to resolve ${moduleName}:`, error.message)
    }
  }

  // Handle @zkpassport packages - resolve them from aztec-contracts
  if (moduleName.startsWith("@zkpassport/")) {
    const aztecContractsPath = path.resolve(__dirname, "../aztec-contracts/node_modules")

    // For sub-path imports like @zkpassport/utils/circuits
    const basePackageName = moduleName.split("/").slice(0, 2).join("/") // @zkpassport/utils
    const packagePath = path.join(aztecContractsPath, basePackageName)

    try {
      const packageJsonPath = path.join(packagePath, "package.json")
      if (require("fs").existsSync(packageJsonPath)) {
        const packageJson = require(packageJsonPath)

        // Handle packages with exports field (like @zkpassport/utils/circuits)
        if (moduleName.includes("/") && moduleName !== basePackageName && packageJson.exports) {
          // Extract the sub-path correctly
          const subPath = moduleName.replace(basePackageName, "")
          const exportKey = `.${subPath}` // Add the dot prefix

          // console.log(`🔍 Looking for export key: ${exportKey} in ${basePackageName}`)

          // First try exact match
          if (packageJson.exports[exportKey]) {
            let targetPath = packageJson.exports[exportKey]

            // Handle complex export objects like { "import": "./dist/esm/circuits/index.js" }
            if (typeof targetPath === "object") {
              // Prefer "import" for ESM, fallback to "default"
              targetPath = targetPath.import || targetPath.default || targetPath.require
            }

            const mainFile = path.join(packagePath, targetPath)
            if (require("fs").existsSync(mainFile)) {
              //   console.log(`✅ Resolved ${moduleName} from ${mainFile}`)
              return {
                filePath: mainFile,
                type: "sourceFile",
              }
            } else {
              console.log(`❌ File not found: ${mainFile}`)
            }
          } else {
            console.log(`❌ Export key ${exportKey} not found in ${basePackageName}`)
            console.log(`Available exports:`, Object.keys(packageJson.exports))
          }
        }

        // Handle main package exports (like @zkpassport/utils)
        if (moduleName === basePackageName && packageJson.exports && packageJson.exports["."]) {
          let targetPath = packageJson.exports["."]

          // Handle complex export objects
          if (typeof targetPath === "object") {
            targetPath = targetPath.import || targetPath.default || targetPath.require
          }

          const mainFile = path.join(packagePath, targetPath)
          if (require("fs").existsSync(mainFile)) {
            // console.log(`✅ Resolved ${moduleName} from ${mainFile}`)
            return {
              filePath: mainFile,
              type: "sourceFile",
            }
          }
        }
      } else {
        console.log(`❌ Package.json not found at: ${packageJsonPath}`)
      }
    } catch (error) {
      console.log(`❌ Failed to resolve ${moduleName}:`, error.message)
    }
  }

  //   if (moduleName === "util") {
  //     return {
  //       filePath: path.resolve(__dirname, "mocks/util.js"),
  //       type: "sourceFile",
  //     }
  //   }

  // Use default resolver for other files
  return context.resolveRequest(context, moduleName, platform)
}

// Add node modules resolution for workspace packages
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, "node_modules"),
  path.resolve(__dirname, "../aztec-contracts/node_modules"), // Prioritize aztec-contracts
  path.resolve(__dirname, "../front-core/node_modules"),
  path.resolve(__dirname, "../../node_modules"),
]

module.exports = withNativeWind(config, { input: "./global.css" })
