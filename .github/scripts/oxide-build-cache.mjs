import { readdirSync, utimesSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const oxideBuildPaths = [
  "vendor/oxide/l1-contracts/node_modules",
  "vendor/oxide/dist/l1_contracts",
  "vendor/oxide/yarn-project/l1-contracts/src/abis",
  ...[
    "oxide-lib-tee",
    "oxide-lib",
    "resolver-lib",
    "tee-enclave",
    "l1-contracts",
    "refund-proof",
    "oxide-client",
    "experiments",
    "migration-lib",
  ].map((pkg) => `vendor/oxide/yarn-project/${pkg}/dest`),
]

// Only an exact cache hit may refresh these outputs: checkout gives unchanged sources new mtimes,
// while the adapter uses mtimes to decide whether to compile. Leave source files untouched.
export function refreshOxideBuild(root) {
  const now = new Date()
  function touchFiles(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = resolve(dir, entry.name)
      if (entry.isDirectory()) touchFiles(path)
      else if (entry.isFile()) utimesSync(path, now, now)
    }
  }
  for (const path of oxideBuildPaths.filter((path) => path.endsWith("/dest"))) {
    touchFiles(resolve(root, path))
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  switch (process.argv[2]) {
    case "paths":
      console.log(`paths<<OXIDE_BUILD_PATHS\n${oxideBuildPaths.join("\n")}\nOXIDE_BUILD_PATHS`)
      console.log(`node-abi=${process.versions.modules}`)
      break
    case "refresh":
      refreshOxideBuild(process.cwd())
      break
    default:
      throw new Error("Usage: node .github/scripts/oxide-build-cache.mjs <paths|refresh>")
  }
}
