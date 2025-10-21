const path = require("path")
const fs = require("fs")
const { resolveFromMobileNodeModules } = require("./utils")

/**
 * Resolve @aztec, @nemi-fi, and @zkpassport packages from workspace packages
 * (aztec-contracts and front-core node_modules)
 */

const resolveFromWorkspace = (moduleName, workspaceNodeModules) => {
  const basePackageName = moduleName.split("/").slice(0, 2).join("/")
  const packagePath = path.join(workspaceNodeModules, basePackageName)

  try {
    const packageJsonPath = path.join(packagePath, "package.json")
    if (!require("fs").existsSync(packageJsonPath)) {
      return null
    }

    const packageJson = require(packageJsonPath)

    // Handle sub-path imports
    if (moduleName.includes("/") && moduleName !== basePackageName && packageJson.exports) {
      const subPath = moduleName.replace(basePackageName, "")
      const exportKey = `.${subPath}`

      // Try exact match first
      if (packageJson.exports[exportKey]) {
        let targetPath = packageJson.exports[exportKey]

        // Handle complex export objects
        if (typeof targetPath === "object") {
          targetPath = targetPath.import || targetPath.default || targetPath.require
        }

        const mainFile = path.join(packagePath, targetPath)
        if (require("fs").existsSync(mainFile)) {
          return {
            filePath: mainFile,
            type: "sourceFile",
          }
        }
      }

      // Try glob patterns
      for (const [pattern, targetPath] of Object.entries(packageJson.exports || {})) {
        if (pattern.includes("*")) {
          let actualTargetPath = targetPath
          if (typeof targetPath === "object") {
            actualTargetPath = targetPath.import || targetPath.default || targetPath.require
          }

          if (pattern === "./*") {
            const patternPrefix = pattern.slice(0, -1)
            if (exportKey.startsWith(patternPrefix)) {
              const relativePath = exportKey.replace(patternPrefix, "")
              let fullTargetPath = actualTargetPath.replace("*", relativePath)

              const resolvedPath = path.resolve(packagePath, fullTargetPath)
              if (require("fs").existsSync(resolvedPath)) {
                return { filePath: resolvedPath, type: "sourceFile" }
              }
            }
          } else if (pattern.includes("/*/")) {
            const parts = pattern.split("*")
            const prefix = parts[0]
            const suffix = parts[1]

            if (exportKey.startsWith(prefix) && exportKey.endsWith(suffix)) {
              const middlePart = exportKey.slice(prefix.length, -suffix.length)
              const fullTargetPath = actualTargetPath.replace("*", middlePart)

              const resolvedPath = path.resolve(packagePath, fullTargetPath)
              if (require("fs").existsSync(resolvedPath)) {
                return { filePath: resolvedPath, type: "sourceFile" }
              }
            }
          } else if (pattern.endsWith("/*")) {
            const patternPrefix = pattern.slice(0, -1)
            if (exportKey.startsWith(patternPrefix)) {
              const relativePath = exportKey.replace(patternPrefix, "")
              let fullTargetPath = actualTargetPath.replace("*", relativePath)

              const resolvedPath = path.resolve(packagePath, fullTargetPath)
              if (require("fs").existsSync(resolvedPath)) {
                return { filePath: resolvedPath, type: "sourceFile" }
              }
            }
          }
        }
      }
    }

    // Handle main package exports
    if (moduleName === basePackageName) {
      if (packageJson.exports && packageJson.exports["."]) {
        let targetPath = packageJson.exports["."]

        if (typeof targetPath === "object") {
          targetPath = targetPath.import || targetPath.default || targetPath.require
        }

        const mainFile = path.join(packagePath, targetPath)
        if (require("fs").existsSync(mainFile)) {
          return {
            filePath: mainFile,
            type: "sourceFile",
          }
        }
      }

      // Fallback to main field
      if (packageJson.main) {
        const mainFile = path.join(packagePath, packageJson.main)
        if (require("fs").existsSync(mainFile)) {
          return {
            filePath: mainFile,
            type: "sourceFile",
          }
        }
      }
    }
  } catch (error) {
    // Silent fail, let default resolver handle it
  }

  return null
}

const tryResolveObsidionPkg = (moduleName) => {
  // First try mobile node_modules resolution for exports-only packages
  const mobileResolved = resolveFromMobileNodeModules(moduleName)
  if (mobileResolved) {
    return mobileResolved
  }

  // Handle @aztec packages (except foundation and mobile forks)
  if (moduleName.startsWith("@aztec/") && !moduleName.startsWith("@aztec/foundation")) {
    // Try aztec-contracts first
    const aztecContractsPath = path.resolve(__dirname, "../../../aztec-contracts/node_modules")
    let resolved = resolveFromWorkspace(moduleName, aztecContractsPath)
    if (resolved) return resolved

    // Fallback to front-core
    const frontCorePath = path.resolve(__dirname, "../../../front-core/node_modules")
    resolved = resolveFromWorkspace(moduleName, frontCorePath)
    if (resolved) return resolved
  }

  // Handle @nemi-fi packages
  if (moduleName.startsWith("@nemi-fi/")) {
    const frontCorePath = path.resolve(__dirname, "../../../front-core/node_modules")
    const resolved = resolveFromWorkspace(moduleName, frontCorePath)
    if (resolved) return resolved
  }

  // Handle @zkpassport packages
  if (moduleName.startsWith("@zkpassport/")) {
    const aztecContractsPath = path.resolve(__dirname, "../../../aztec-contracts/node_modules")
    const resolved = resolveFromWorkspace(moduleName, aztecContractsPath)
    if (resolved) return resolved
  }

  return null
}

module.exports = { tryResolveObsidionPkg }
