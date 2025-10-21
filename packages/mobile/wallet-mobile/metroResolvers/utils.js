const path = require("path")
const fs = require("fs")

const MOBILE_NODE_MODULES = [
  path.resolve(__dirname, "../../pxe/node_modules"),
  path.resolve(__dirname, "../../simulator/node_modules"),
  path.resolve(__dirname, "../../bb-prover/node_modules"),
  path.resolve(__dirname, "../../kv-store/node_modules"),
  path.resolve(__dirname, "../../foundation/node_modules"),
  path.resolve(__dirname, "../../bb-rn.js/node_modules"),
  path.resolve(__dirname, "../../acvm_rn_js/node_modules"),
  path.resolve(__dirname, "../../../aztec-contracts/node_modules"),
  path.resolve(__dirname, "../../../front-core/node_modules"),
  path.resolve(__dirname, "../../../node_modules"),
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
      const conditions = ["require", "react-native", "browser", "import", "default", "."]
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
  // Only handle @aztec packages (except foundation which has its own resolver)
  //   if (!moduleName.startsWith("@aztec/") || moduleName.startsWith("@aztec/foundation")) {
  //     return null
  //   }
  if (moduleName.startsWith("@aztec/foundation")) {
    return null
  }

  // Mobile packages that have @aztec dependencies
  const mobilePackages = ["pxe", "bb-prover", "simulator", "kv-store"]

  for (const pkg of mobilePackages) {
    const packagePath = path.resolve(__dirname, `../../${pkg}/node_modules/${moduleName}`)
    const packageJsonPath = path.join(packagePath, "package.json")

    if (fs.existsSync(packageJsonPath)) {
      try {
        const packageJson = require(packageJsonPath)

        // Prefer exports map if present
        if (packageJson.exports) {
          const candidates = []
          if (typeof packageJson.exports === "string") {
            candidates.push(packageJson.exports)
          } else if (typeof packageJson.exports === "object") {
            // Try common condition keys for RN
            const conditions = ["react-native", "browser", "import", "require", "default", "."]
            for (const key of conditions) {
              if (packageJson.exports[key]) {
                const value = packageJson.exports[key]
                if (typeof value === "string") candidates.push(value)
                else if (typeof value === "object") {
                  const v = value.import || value.default || value.require
                  if (v) candidates.push(v)
                }
              }
            }
          }
          for (const rel of candidates) {
            const resolved = tryResolveWithExtensions(packagePath, rel)
            if (resolved) {
              // If resolved file is a re-export (export * from './foo'), resolve the actual file
              const actualFile = resolveReExport(resolved, packagePath)
              return { filePath: actualFile, type: "sourceFile" }
            }
          }
        }

        // Fallback to main field
        if (packageJson.main) {
          const resolved = tryResolveWithExtensions(packagePath, packageJson.main)
          if (resolved) {
            const actualFile = resolveReExport(resolved, packagePath)
            return { filePath: actualFile, type: "sourceFile" }
          }
        }
      } catch (error) {
        // Silent fail, let default resolver handle it
        continue
      }
    }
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
