/**
 * Metro resolver composition
 * Combines all resolver modules in priority order
 */
const path = require("path")

const { tryResolveMobilePkg } = require("./pxe")
const { tryResolveFoundation } = require("./foundation")
const { tryResolveNodePolyfill } = require("./nodePolyfills")
const { tryResolveObsidionPkg } = require("./obsidion")
const { resolveFromMobileNodeModules } = require("./utils")

/**
 * Main resolver function
 * Tries resolvers in order of priority:
 * 1. Mobile forks (pxe, simulator, kv-store, bb-prover)
 * 2. Foundation (forked)
 * 3. Node polyfills and mocks
 * 4. Other @aztec/@nemi-fi/@zkpassport packages from workspaces
 */
const createCustomResolver = (defaultResolver) => {
  return (context, moduleName, platform) => {
    const isBlockedPath = (p) =>
      !!p &&
      (p.includes(`${path.sep}packages${path.sep}backend${path.sep}`) ||
        p.includes(`${path.sep}packages${path.sep}example-app${path.sep}`) ||
        p.includes(`${path.sep}packages${path.sep}wallet-web${path.sep}`))
    const isInNodeModules = (p) => !!p && p.includes(`${path.sep}node_modules${path.sep}`)
    const isInMobileFork = (p) =>
      !!p && p.includes(`${path.sep}packages${path.sep}mobile${path.sep}`)
    const allow = (res) => {
      if (!res) return null
      const p = res.filePath
      if (!p) return null
      if (isBlockedPath(p)) return null
      // Allow files from node_modules OR from mobile forks (foundation, pxe, simulator, etc.)
      if (!isInNodeModules(p) && !isInMobileFork(p)) return null
      return res
    }

    // Try forked foundation
    const foundation = allow(tryResolveFoundation(moduleName))
    if (foundation) return foundation

    // Try mobile forks (pxe, simulator, kv-store, bb-prover)
    const mobile = allow(tryResolveMobilePkg(moduleName))
    if (mobile) return mobile

    // Try Node.js polyfills and mocks
    const nodePolyfill = allow(tryResolveNodePolyfill(moduleName))
    if (nodePolyfill) return nodePolyfill

    // Try mobile node_modules (for @aztec deps of mobile packages)
    const mobileNodeModules = allow(resolveFromMobileNodeModules(moduleName))
    if (mobileNodeModules) return mobileNodeModules

    // Try other workspace packages
    const obsidion = allow(tryResolveObsidionPkg(moduleName))
    if (obsidion) return obsidion

    // Fallback to default resolver (always return its result to avoid null errors)
    const defaultResolution = defaultResolver(context, moduleName, platform)
    if (defaultResolution && defaultResolution.filePath) {
      const p = defaultResolution.filePath
      if (isBlockedPath(p)) {
        throw new Error(`Module "${moduleName}" resolved to blocked path: ${p}`)
      }
    }
    return defaultResolution
  }
}

/*

below doesn't happen if i disable watcher and resolver for mobile packages.
meaning that mobile resolver / watcher is the cause of the issue.
all of forked mobile pkgs use foundation as direct dependency.

Metro has encountered an error: SHA-1 for file /Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/foundation/node_modules/Hash.js/lib/hash.js is not computed.
         Potential causes:
           1) You have symlinks in your project - watchman does not follow symlinks.
           2) Check `blockList` in your metro.config.js and make sure it isn't excluding the file path.: /Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/metro@0.80.12/node_modules/metro/src/node-haste/DependencyGraph.js (179:13)

  177 |     const sha1 = this._fileSystem.getSha1(filename);
  178 |     if (!sha1) {
> 179 |       throw new ReferenceError(`SHA-1 for file ${filename} is not computed.
      |             ^
  180 |          Potential causes:
  181 |            1) You have symlinks in your project - watchman does not follow symlinks.
  182 |            2) Check \`blockList\` in your metro.config.js and make sure it isn't excluding the file path.`);

RCTFatal
__28-[RCTCxxBridge handleError:]_block_invoke
_dispatch_call_block_and_release
_dispatch_client_callout
_dispatch_main_queue_drain
_dispatch_main_queue_callback_4CF
__CFRUNLOOP_IS_SERVICING_THE_MAIN_DISPATCH_QUEUE__
__CFRunLoopRun
CFRunLoopRunSpecific
GSEventRunModal
-[UIApplication _run]
UIApplicationMain
__debug_main_executable_dylib_entry_point
start_sim
0x0




*/

module.exports = { createCustomResolver }
