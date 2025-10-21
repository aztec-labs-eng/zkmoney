const path = require("path")
const { resolveFromMobileNodeModules, resolveViaNode, resolveBareModuleFile } = require("./utils")

/**
 * Resolve mobile fork packages (pxe, simulator, kv-store, bb-prover)
 * These take priority over npm versions
 */

const resolveFromMobileFork = (pkgRelPath, subpath = "") => {
  const pkgRoot = path.resolve(__dirname, `../../${pkgRelPath}`)
  try {
    const pkgJson = require(path.join(pkgRoot, "package.json"))
    const exports = pkgJson.exports || {}
    const key = subpath ? `./${subpath}` : "."
    let target = exports[key] || exports[key]?.default
    if (!target) return null
    return path.resolve(pkgRoot, target)
  } catch (e) {
    return null
  }
}

// const tryResolveMobilePkg = (moduleName) => {
//   switch (true) {
//     case moduleName === "@aztec/pxe" || moduleName.startsWith("@aztec/pxe/"): {
//       const sub = moduleName.replace("@aztec/pxe", "").replace(/^\//, "")
//       const file = resolveFromMobileFork("pxe", sub)
//       if (file) return { filePath: file, type: "sourceFile" }
//       break
//     }
//     case moduleName === "@aztec/simulator" || moduleName.startsWith("@aztec/simulator/"): {
//       const sub = moduleName.replace("@aztec/simulator", "").replace(/^\//, "")
//       const file = resolveFromMobileFork("simulator", sub)
//       if (file) return { filePath: file, type: "sourceFile" }
//       break
//     }
//     case moduleName === "@aztec/kv-store" || moduleName.startsWith("@aztec/kv-store/"): {
//       const sub = moduleName.replace("@aztec/kv-store", "").replace(/^\//, "")
//       const file = resolveFromMobileFork("kv-store", sub)
//       if (file) return { filePath: file, type: "sourceFile" }
//       break
//     }
//     case moduleName === "@aztec/bb-prover" || moduleName.startsWith("@aztec/bb-prover/"): {
//       const sub = moduleName.replace("@aztec/bb-prover", "").replace(/^\//, "")
//       const file = resolveFromMobileFork("bb-prover", sub)
//       if (file) return { filePath: file, type: "sourceFile" }
//       break
//     }

//     // sub deps
//     case moduleName === "@aztec/key-store" || moduleName.startsWith("@aztec/key-store/"): {
//       return {
//         type: "sourceFile",
//         filePath: require.resolve("../../pxe/node_modules/@aztec/key-store/dest/index.js"),
//       }
//       break
//     }

//     // sub deps
//   }
//   return null
// }

const tryResolveMobilePkg = (moduleName) => {
  // First, try resolving the mobile fork packages themselves
  const mobileForks = {
    "@aztec/pxe": "pxe",
    "@aztec/simulator": "simulator",
    "@aztec/kv-store": "kv-store",
    "@aztec/bb-prover": "bb-prover",
  }

  for (const [pkgName, pkgFolderName] of Object.entries(mobileForks)) {
    if (moduleName === pkgName || moduleName.startsWith(pkgName + "/")) {
      const sub = moduleName.replace(pkgName, "").replace(/^\//, "")
      const file = resolveFromMobileFork(pkgFolderName, sub)
      if (file) return { filePath: file, type: "sourceFile" }
    }
  }

  // // Then, try resolving ANY dependency from mobile packages' node_modules
  // // This handles @aztec/key-store, ohash, and any other dep
  // return resolveFromMobileNodeModules(moduleName)
  // Resolve any dependency of the mobile forks from their node_modules
  const depFromMobile = resolveFromMobileNodeModules(moduleName)
  if (depFromMobile) return depFromMobile

  // Fallback: resolve from workspace node_modules (pnpm layout included)
  const depFromWorkspace = resolveViaNode(moduleName)
  if (depFromWorkspace) return depFromWorkspace

  // Absolute last resort: resolve the actual file for the bare specifier
  const nodeFile = resolveBareModuleFile(moduleName)
  if (nodeFile) return nodeFile

  return null
}

module.exports = { tryResolveMobilePkg }
