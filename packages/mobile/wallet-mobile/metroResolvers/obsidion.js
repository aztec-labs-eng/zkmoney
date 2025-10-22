const path = require("path")
const fs = require("fs")
// const { resolveFromMobileNodeModules } = require("./utils")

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
  // Try mobile node_modules resolution for exports-only packages
  // const mobileResolved = resolveFromMobileNodeModules(moduleName)
  // if (mobileResolved) {
  //   return mobileResolved
  // }

  // Handle @obsidion packages (symlinked via link: protocol in package.json)
  // Metro doesn't follow link: symlinks by default, so we need explicit resolution
  if (moduleName.startsWith("@obsidion/")) {
    const obsidionMap = {
      "@obsidion/front-core": path.resolve(__dirname, "../../../front-core"),
      "@obsidion/sdk": path.resolve(__dirname, "../../../aztec-contracts"),
    }

    for (const [pkgName, pkgPath] of Object.entries(obsidionMap)) {
      if (moduleName === pkgName || moduleName.startsWith(pkgName + "/")) {
        try {
          const packageJsonPath = path.join(pkgPath, "package.json")
          if (!fs.existsSync(packageJsonPath)) continue

          const packageJson = require(packageJsonPath)

          // Check for react-native field first (React Native specific entry point)
          if (packageJson["react-native"]) {
            const rnFile = path.join(pkgPath, packageJson["react-native"])
            if (fs.existsSync(rnFile)) {
              return { filePath: rnFile, type: "sourceFile" }
            }
          }

          // Fallback to main field
          if (packageJson.main) {
            const mainFile = path.join(pkgPath, packageJson.main)
            if (fs.existsSync(mainFile)) {
              return { filePath: mainFile, type: "sourceFile" }
            }
          }
        } catch (e) {
          // Continue to next
        }
      }
    }
  }

  // All other packages (@aztec, @zkpassport, @nemi-fi) should be resolved via default Metro
  return null
}

module.exports = { tryResolveObsidionPkg }
