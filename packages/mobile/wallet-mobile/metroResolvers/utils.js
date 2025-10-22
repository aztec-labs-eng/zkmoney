const path = require("path")
const fs = require("fs")

const MOBILE_NODE_MODULES = [
  path.resolve(__dirname, "../node_modules"), // wallet-mobile node_modules
  path.resolve(__dirname, "../../pxe/node_modules"),
  path.resolve(__dirname, "../../simulator/node_modules"),
  path.resolve(__dirname, "../../bb-prover/node_modules"),
  path.resolve(__dirname, "../../kv-store/node_modules"),
  path.resolve(__dirname, "../../foundation/node_modules"),
  path.resolve(__dirname, "../../bb-rn.js/node_modules"),
  path.resolve(__dirname, "../../acvm_rn_js/node_modules"),
]

function findPkgRootInKnownNodeModules(moduleName) {
  for (const nm of MOBILE_NODE_MODULES) {
    const candidate = path.join(nm, moduleName)
    const pkgJson = path.join(candidate, "package.json")
    if (fs.existsSync(pkgJson)) {
      return { pkgRoot: candidate, pkgJsonPath: pkgJson }
    }
  }
  return null
}

// function resolveFromWorkspaceNodeModules(moduleName) {
//   try {
//     // Find the real package root anywhere Node can resolve it (handles pnpm layout)
//     const pkgJsonPath = require.resolve(`${moduleName}/package.json`, { paths: [__dirname] })
//     const pkgRoot = require("path").dirname(pkgJsonPath)
//     const pkgJson = require(pkgJsonPath)

//     // Prefer exports, then main
//     const candidates = []
//     if (typeof pkgJson.exports === "string") {
//       candidates.push(pkgJson.exports)
//     } else if (pkgJson.exports && typeof pkgJson.exports === "object") {
//       const conditions = ["react-native", "browser", "import", "require", "default", "."]
//       for (const key of conditions) {
//         const v = pkgJson.exports[key]
//         if (!v) continue
//         if (typeof v === "string") candidates.push(v)
//         else if (typeof v === "object") {
//           const t = v.import || v.default || v.require
//           if (t) candidates.push(t)
//         }
//       }
//     }
//     if (pkgJson.main) candidates.push(pkgJson.main)

//     for (const rel of candidates) {
//       const resolved = tryResolveWithExtensions(pkgRoot, rel)
//       if (resolved) {
//         const actual = resolveReExport(resolved, pkgRoot)
//         return { filePath: actual, type: "sourceFile" }
//       }
//     }
//   } catch (_) {
//     // fall through
//   }
//   return null
// }

function resolveBareModuleFile(moduleName) {
  // Try to resolve concrete file from a symlinked node_modules (not pnpm store)
  const found = findPkgRootInKnownNodeModules(moduleName)
  if (!found) return null
  const { pkgRoot } = found

  // Common entry guesses when no package.json fields help
  const guesses = ["./index", "./dist/index", "./lib/index"]
  for (const g of guesses) {
    const p = tryResolveWithExtensions(pkgRoot, g)
    if (p) return { filePath: p, type: "sourceFile" }
  }
  return null
}

// function resolveViaNode(moduleName, extraSearchDirs = []) {
//   try {
//     // Ask Node to find the package.json anywhere (handles pnpm layout, nested node_modules, sub-sub deps)
//     const pkgJsonPath = require.resolve(`${moduleName}/package.json`, {
//       paths: [
//         __dirname,
//         path.resolve(__dirname, "../pxe"),
//         path.resolve(__dirname, "../simulator"),
//         path.resolve(__dirname, "../bb-prover"),
//         path.resolve(__dirname, "../kv-store"),
//         path.resolve(__dirname, "../foundation"),
//         path.resolve(__dirname, "../bb-rn.js"),
//         path.resolve(__dirname, "../acvm_rn_js"),
//         path.resolve(__dirname, "../../aztec-contracts"),
//         path.resolve(__dirname, "../../front-core"),
//         path.resolve(__dirname, "../../../"),
//         ...extraSearchDirs,
//       ],
//     })

//     const pkgRoot = path.dirname(pkgJsonPath)
//     const pkgJson = require(pkgJsonPath)

//     // Prefer exports conditions, then main
//     const candidates = []
//     if (typeof pkgJson.exports === "string") candidates.push(pkgJson.exports)
//     else if (pkgJson.exports && typeof pkgJson.exports === "object") {
//       const conditions = ["react-native", "require", "browser", "import", "default", "."]
//       for (const key of conditions) {
//         const v = pkgJson.exports[key]
//         if (!v) continue
//         if (typeof v === "string") candidates.push(v)
//         else if (typeof v === "object") {
//           const t = v.import || v.default || v.require
//           if (t) candidates.push(t)
//         }
//       }
//     }
//     if (pkgJson.main) candidates.push(pkgJson.main)
//     for (const rel of candidates) {
//       const resolved = tryResolveWithExtensions(pkgRoot, rel)
//       if (resolved) {
//         const actual = resolveReExport(resolved, pkgRoot)
//         return { filePath: actual, type: "sourceFile" }
//       }
//     }

//     // As a last resort, try index.* at package root
//     const fallback = tryResolveWithExtensions(pkgRoot, "./index")
//     if (fallback) return { filePath: resolveReExport(fallback, pkgRoot), type: "sourceFile" }
//   } catch (_) {
//     // fall through
//   }
//   return null
// }

function resolveViaNode(moduleName) {
  try {
    const found = findPkgRootInKnownNodeModules(moduleName)
    if (!found) return null
    const { pkgRoot, pkgJsonPath } = found
    const pkgJson = require(pkgJsonPath)

    const candidates = []
    if (typeof pkgJson.exports === "string") candidates.push(pkgJson.exports)
    else if (pkgJson.exports && typeof pkgJson.exports === "object") {
      // const conditions = ["require", "react-native", "browser", "import", "default", "."]
      const conditions = ["require", "browser", "import", "default", "."]
      for (const key of conditions) {
        const v = pkgJson.exports[key]
        if (!v) continue
        if (typeof v === "string") candidates.push(v)
        else if (typeof v === "object") {
          const t = v.require || v.import || v.default
          if (t) candidates.push(t)
        }
      }
    }
    if (pkgJson.main) candidates.push(pkgJson.main)

    for (const rel of candidates) {
      const resolved = tryResolveWithExtensions(pkgRoot, rel)
      if (resolved) return { filePath: resolveReExport(resolved, pkgRoot), type: "sourceFile" }
    }
    const fallback = tryResolveWithExtensions(pkgRoot, "./index")
    if (fallback) return { filePath: resolveReExport(fallback, pkgRoot), type: "sourceFile" }
  } catch (_) {}
  return null
}

/**
 * Resolve @aztec packages from mobile packages' node_modules
 * Handles exports-only packages that Metro's default resolver can't handle
 */
const resolveFromMobileNodeModules = (moduleName) => {
  if (moduleName.startsWith("@aztec/foundation")) {
    return null
  }

  // Parse package name and subpath from moduleName
  // e.g., "@aztec/stdlib/abi" -> packageName: "@aztec/stdlib", subpath: "/abi"
  let packageName = moduleName
  let subpath = ""

  if (moduleName.startsWith("@")) {
    // Scoped package: @scope/name or @scope/name/subpath
    const parts = moduleName.split("/")
    if (parts.length > 2) {
      packageName = `${parts[0]}/${parts[1]}`
      subpath = "/" + parts.slice(2).join("/")
    }
  } else {
    // Unscoped package: name or name/subpath
    const firstSlash = moduleName.indexOf("/")
    if (firstSlash !== -1) {
      packageName = moduleName.substring(0, firstSlash)
      subpath = moduleName.substring(firstSlash)
    }
  }

  // Try to find the package in known node_modules
  const found = findPkgRootInKnownNodeModules(packageName)
  if (!found) return null

  const { pkgRoot, pkgJsonPath } = found

  try {
    const packageJson = require(pkgJsonPath)

    // Handle subpath exports
    if (subpath && packageJson.exports) {
      const exportKey = `.${subpath}` // exports use "./subpath" format
      if (typeof packageJson.exports === "object" && packageJson.exports[exportKey]) {
        const exportTarget = packageJson.exports[exportKey]

        // Helper to resolve nested conditional exports
        const resolveNestedExport = (target) => {
          if (typeof target === "string") return target
          if (!target || typeof target !== "object") return null

          // Try common export conditions in order of priority
          // const conditions = ["react-native", "browser", "import", "require", "default"]
          const conditions = ["browser", "import", "require", "default"]
          for (const condition of conditions) {
            if (target[condition]) {
              // Recursively resolve in case it's nested
              const resolved = resolveNestedExport(target[condition])
              if (resolved) return resolved
            }
          }
          return null
        }

        const targetPath = resolveNestedExport(exportTarget)
        if (targetPath) {
          const resolved = tryResolveWithExtensions(pkgRoot, targetPath)
          if (resolved) {
            return { filePath: resolveReExport(resolved, pkgRoot), type: "sourceFile" }
          }
        }
      }
      // If subpath not found in exports, return null
      return null
    }

    // No subpath - resolve main entry
    if (packageJson.exports) {
      const candidates = []
      if (typeof packageJson.exports === "string") {
        candidates.push(packageJson.exports)
      } else if (typeof packageJson.exports === "object") {
        // const conditions = ["react-native", "browser", "import", "require", "default", "."]
        const conditions = ["browser", "import", "require", "default", "."]
        for (const key of conditions) {
          const value = packageJson.exports[key]
          if (!value) continue
          if (typeof value === "string") candidates.push(value)
          else if (typeof value === "object") {
            const v = value.import || value.default || value.require
            if (v) candidates.push(v)
          }
        }
      }
      for (const rel of candidates) {
        const resolved = tryResolveWithExtensions(pkgRoot, rel)
        if (resolved) {
          return { filePath: resolveReExport(resolved, pkgRoot), type: "sourceFile" }
        }
      }
    }

    // Fallback to main field
    if (packageJson.main) {
      const resolved = tryResolveWithExtensions(pkgRoot, packageJson.main)
      if (resolved) {
        return { filePath: resolveReExport(resolved, pkgRoot), type: "sourceFile" }
      }
    }
  } catch (error) {
    // Silent fail
  }

  return null
}

// Check if file is a simple re-export and resolve to actual implementation
const resolveReExport = (filePath, packagePath) => {
  try {
    const content = fs.readFileSync(filePath, "utf8")
    // Check for simple re-export pattern: export * from './something'
    const reExportMatch = content.match(/^export \* from ['"]\.\/([^'"]+)['"];?\s*$/m)
    if (reExportMatch) {
      const targetFile = reExportMatch[1]
      // Resolve the target file with extensions
      const resolved = tryResolveWithExtensions(
        packagePath,
        path.dirname(filePath.replace(packagePath, "")) + "/" + targetFile,
      )
      if (resolved) return resolved
    }
  } catch (e) {
    // If we can't read or parse, return original
  }
  return filePath
}

// Attempt Node-style resolution with extensions and directory index
const tryResolveWithExtensions = (baseDir, relativePath) => {
  const full = path.join(baseDir, relativePath)
  // Direct file
  if (fs.existsSync(full) && fs.statSync(full).isFile()) return full
  // Try extensions Metro supports
  const exts = [
    ".ios.ts",
    ".native.ts",
    ".ts",
    ".ios.tsx",
    ".native.tsx",
    ".tsx",
    ".mjs",
    ".ios.js",
    ".native.js",
    ".js",
    ".jsx",
    ".json",
    ".cjs",
  ]
  for (const ext of exts) {
    const p = full.endsWith(ext) ? full : full + ext
    if (fs.existsSync(p)) return p
  }
  // Directory index
  if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
    for (const ext of exts) {
      const p = path.join(full, "index" + ext)
      if (fs.existsSync(p)) return p
    }
  }
  return null
}

module.exports = {
  resolveFromMobileNodeModules,
  //   resolveFromWorkspaceNodeModules, // add export
  resolveBareModuleFile,
  resolveViaNode, // export
  resolveReExport,
  tryResolveWithExtensions,
}
