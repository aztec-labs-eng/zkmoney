const path = require("path")

/**
 * PRIORITY resolver for @aztec/foundation
 * Redirects ALL foundation imports to our forked version in packages/mobile/foundation
 */

const tryResolveFoundation = (moduleName) => {
  if (!moduleName.startsWith("@aztec/foundation")) {
    return null
  }

  const foundationPath = path.resolve(__dirname, "../../foundation")

  try {
    // Handle base package import (@aztec/foundation)
    if (moduleName === "@aztec/foundation") {
      const mainFile = path.join(foundationPath, "dest/index.js")
      if (require("fs").existsSync(mainFile)) {
        return {
          filePath: mainFile,
          type: "sourceFile",
        }
      } else {
        throw new Error(`Forked foundation main file not found: ${mainFile}`)
      }
    }

    // Handle sub-path imports (@aztec/foundation/crypto, @aztec/foundation/fields, etc.)
    if (moduleName.includes("/") && moduleName !== "@aztec/foundation") {
      const packageJsonPath = path.join(foundationPath, "package.json")
      if (!require("fs").existsSync(packageJsonPath)) {
        throw new Error(`Forked foundation package.json not found: ${packageJsonPath}`)
      }

      const packageJson = require(packageJsonPath)

      // Extract the sub-path correctly
      const subPath = moduleName.replace("@aztec/foundation", "")
      const exportKey = `.${subPath}` // Add the dot prefix

      // Check if the export exists in our forked foundation
      if (packageJson.exports && packageJson.exports[exportKey]) {
        const targetPath = packageJson.exports[exportKey]
        const resolvedPath = path.join(foundationPath, targetPath)

        if (require("fs").existsSync(resolvedPath)) {
          return {
            filePath: resolvedPath,
            type: "sourceFile",
          }
        } else {
          throw new Error(`Forked foundation file not found: ${resolvedPath}`)
        }
      } else {
        throw new Error(
          `Export key ${exportKey} not found in forked foundation. Available: ${Object.keys(
            packageJson.exports || {},
          ).join(", ")}`,
        )
      }
    }
  } catch (error) {
    console.error(
      `❌ CRITICAL: Failed to resolve ${moduleName} from forked foundation:`,
      error.message,
    )
    // FORCE FAILURE - do not allow fallback to official @aztec/foundation version
    throw new Error(`Must use forked @aztec/foundation for ${moduleName}: ${error.message}`)
  }

  return null
}

module.exports = { tryResolveFoundation }
