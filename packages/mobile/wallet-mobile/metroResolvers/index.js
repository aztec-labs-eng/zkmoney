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
 * 1. Block irrelevant backend packages - via blockList
 * 2. Handle special cases (ethers/utils) - via aliases
 * 3. Workspace package resolution (front-core, sdk symlinks)
 *
 * Note: Node.js polyfills/mocks are handled in metro.config.js extraNodeModules
 *
 * NOTE: The heavy lifting (forcing deps to use local packages) is done by
 * pnpm.overrides at install time. Metro just needs to find the actual files.
 */
const path = require("path")
const {
  resolveV4Generation,
  resolveOxideCircuitJson,
  resolveAccountsStubArtifact,
  isV4Origin,
  DEFAULT_V4_ROOT,
  V4_REWRITE_SCOPES,
} = require("./generationV4Resolver")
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
// wallet-mobile's own expo copy — see the expo single-instance pin below.
const WALLET_MOBILE_EXPO_DIR = path.dirname(
  require.resolve("expo/package.json", { paths: [path.resolve(__dirname, "..")] }),
)

const createCustomResolver = (rawDefaultResolver) => {
  // Post-filter every delegated resolution: re-anchor any file that resolved into a
  // FOREIGN expo copy onto wallet-mobile's own expo. The specifier-prefix pin below
  // can't catch everything — expo's own resolver (wrapped here as the fallback)
  // redirects react-native's relative `../Utilities/HMRClient` import to
  // `expo/src/async-require/hmr.ts` and resolves it via pnpm's hidden hoist, which
  // serves bb-rn-tester's expo@54 (web-only hmr: unguarded `document`, breaks
  // HMRClient.setup on native).
  const defaultResolver = (context, moduleName, platform) => {
    const res = rawDefaultResolver(context, moduleName, platform)
    if (
      res?.type === "sourceFile" &&
      !res.filePath.startsWith(WALLET_MOBILE_EXPO_DIR) &&
      /\/node_modules\/\.pnpm\/expo@[0-9]/.test(res.filePath)
    ) {
      const sub = res.filePath.split(/\/node_modules\/expo\//)[1]
      if (sub) {
        const pinned = path.join(WALLET_MOBILE_EXPO_DIR, sub)
        if (require("fs").existsSync(pinned)) {
          if (DEBUG) console.log(`[resolver:expo-pin] ${res.filePath} -> ${pinned}`)
          return { type: "sourceFile", filePath: pinned }
        }
      }
    }
    return res
  }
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

    // Pin `expo` and every `expo/*` subpath to wallet-mobile's own copy.
    // bb-rn-tester still declares expo 54, and pnpm's hidden hoist
    // (.pnpm/node_modules) serves that copy to any resolution that falls
    // through normal walk-up — notably react-native's HMRClient alias, which
    // imports the explicit file `expo/src/async-require/hmr.ts` (extension
    // given, so platform expansion never applies) and lands on 54's web-only
    // HMR client: `document` is undeclared on native, HMRClient.setup()
    // throws, and dev split-bundle registration then dies with "Expected
    // HMRClient.setup() call at startup".
    if (moduleName === "expo" || moduleName.startsWith("expo/")) {
      const target =
        moduleName === "expo"
          ? WALLET_MOBILE_EXPO_DIR
          : path.join(WALLET_MOBILE_EXPO_DIR, moduleName.slice("expo/".length))
      return defaultResolver(context, target, platform)
    }

    // The frozen v4 generation's @obsidion/l1-bridge barrel re-exports Node-only
    // deploy + test-attestation CLIs (openssl/execSync, @oxide/end-to-end, node:*);
    // evaluating them at load hits `Object.keys(...)` over metro's empty
    // crypto/child_process mocks → boot crash. Stub them to empty. The live v5
    // workspace has no l1-bridge, so this only fires for v4-generation origins.
    if (
      /[/\\]l1-bridge[/\\-]/.test(context.originModulePath || "") &&
      /(^|\/)(deploy|testAttestation\/gen_test_attestation|testAttestation\/deploy_test_cert_manager)\.js$/.test(
        moduleName,
      )
    ) {
      return { type: "empty" }
    }

    // Generation-scoped resolution: @aztec/* imports whose ORIGIN is inside the
    // v4 generation tree resolve into the v4 physical install — transitively,
    // so v4's internal foundation/bb.js imports never leak onto the shared
    // workspace forks. Must run before every shared @aztec rule.
    const v4Resolution = resolveV4Generation(context, moduleName)
    if (v4Resolution) return v4Resolution

    // v4-origin scoped import the mini-resolver couldn't place (exotic exports shape,
    // subpath it doesn't model): let Metro's default resolution try, but only accept a
    // result INSIDE the v4 tree (nearest-node_modules walk-up from a v4 origin normally
    // lands there). Anything landing on the shared/live tree is a generation cross-wire
    // that surfaces later as the cryptic mega_vk_as_fields 4064-vs-4576 proving error —
    // fail the bundle with the real story instead.
    // Shadowed packages are exempt: their correct target is OUTSIDE the v4 tree (JSI forks,
    // live proving-progress), so they must fall through to the shared rules below — and the
    // v4 tree's own copies (upstream WASM bb/acvm/noirc) must never win by being "in-tree".
    const V4_GUARD_EXEMPT = [
      "@aztec/bb.js",
      "@aztec/noir-acvm_js",
      "@aztec/noir-noirc_abi",
      "@obsidion/proving-progress",
    ]
    if (
      isV4Origin(context.originModulePath) &&
      V4_REWRITE_SCOPES.some((scope) => moduleName.startsWith(scope)) &&
      !V4_GUARD_EXEMPT.some((pkg) => moduleName === pkg || moduleName.startsWith(pkg + "/"))
    ) {
      let fallback = null
      try {
        fallback = defaultResolver(context, moduleName, platform)
      } catch {
        // unresolvable everywhere — fail loud below with the cross-wire message
      }
      const inV4Tree =
        fallback &&
        fallback.filePath &&
        fallback.filePath.startsWith(DEFAULT_V4_ROOT + path.sep)
      if (inV4Tree) {
        if (DEBUG) console.log(`[resolver:gen-v4] ${moduleName} -> ${fallback.filePath} (default, in-tree)`)
        return fallback
      }
      throw new Error(
        `[resolver:gen-v4] v4-origin import "${moduleName}" (from ${context.originModulePath}) does not ` +
          `resolve inside the v4 tree${fallback && fallback.filePath ? ` (default resolution lands on ${fallback.filePath})` : ""}. ` +
          `Refusing to fall back to the live v5 workspace — that cross-wire fails proving later with ` +
          `"mega_vk_as_fields: expected 4064, got 4576". The v4 snapshot is likely missing or mid-rebuild: ` +
          `rebuild it (packages/mobile/scripts/snapshot-v4.sh) and restart Metro with a clean cache.`,
      )
    }

    // Force the WASM crypto packages to the native JSI forks for EVERY importer.
    // The mobile pnpm.override only rewires the mobile workspace's own node_modules,
    // so transitive importers pulled from the ROOT .pnpm store (e.g. @aztec/noir-noir_js
    // → @aztec/noir-acvm_js) still resolve upstream WASM — whose nodejs entry runs
    // `readFileSync(`${__dirname}/acvm_js_bg.wasm`)` at load and throws (no __dirname / no
    // WASM in RN). Mobile is native-only, never WASM. v4-origin imports are
    // shadowed inside generationV4Resolver before it routes everything else to
    // the frozen v4 install.
    const NATIVE_FORK_MAINS = {
      "@aztec/noir-acvm_js": path.resolve(__dirname, "../../noir/acvm_rn_js/dest/index.js"),
      "@aztec/noir-noirc_abi": path.resolve(__dirname, "../../noir/noirc_abi_rn/dest/index.js"),
      "@aztec/bb.js": path.resolve(__dirname, "../../aztec/bb-rn.js/dest/index.js"),
    }
    for (const pkg of Object.keys(NATIVE_FORK_MAINS)) {
      if (moduleName === pkg || moduleName.startsWith(pkg + "/")) {
        return { type: "sourceFile", filePath: NATIVE_FORK_MAINS[pkg] }
      }
    }

    // @aztec/accounts stub JSON (relative dynamic import from stub/lazy.js).
    // Generation-aware: v4-origin pins to generations/v4 accounts (VK 4064);
    // shared stack re-anchors / falls back to root .pnpm (see helper).
    const stubArtifactResolution = resolveAccountsStubArtifact(context, moduleName)
    if (stubArtifactResolution) return stubArtifactResolution

    // Oxide refund-circuit JSON: default vendor/oxide. Only the frozen v4
    // refund-proof artifact (generations/v4/.../refund-proof/) opts into the
    // v4 snapshot circuits — see resolveOxideCircuitJson.
    const oxideCircuitResolution = resolveOxideCircuitJson(context, moduleName)
    if (oxideCircuitResolution) return oxideCircuitResolution

    // @aztec/noir-contracts.js is absent from the mobile workspace, so Metro
    // resolves it from the root pnpm store — which holds a stale 4.3.0 copy
    // alongside v5. Its `dest/<Name>.js` does a relative
    // `import '../artifacts/<c>.json'`, and the 4.3.0 artifacts lack the
    // `function_locations` field the v5 loadContractArtifact schema requires
    // (crashes on FeeJuice at boot). Force the v5 store copy so the relative
    // artifact imports anchor on v5 JSON. Glob the store — the pnpm peer-suffix
    // makes the exact dir name unpredictable (same approach as the stubs above).
    if (moduleName === "@aztec/noir-contracts.js" || moduleName.startsWith("@aztec/noir-contracts.js/")) {
      const fs = require("fs")
      const pnpmRoot = path.resolve(__dirname, "../../../../node_modules/.pnpm")
      try {
        // Matches both the stable pin (@5.0.0_peer-suffix) and nightly dirs; prefer
        // stable when a stale nightly dir survives in the store.
        const v5Dirs = fs.readdirSync(pnpmRoot).filter((e) => e.startsWith("@aztec+noir-contracts.js@5.0.0"))
        const v5Dir = v5Dirs.find((e) => !e.includes("-nightly")) || v5Dirs[0]
        if (v5Dir) {
          const destDir = path.join(pnpmRoot, v5Dir, "node_modules/@aztec/noir-contracts.js/dest")
          const sub =
            moduleName === "@aztec/noir-contracts.js" ? "index" : moduleName.slice("@aztec/noir-contracts.js/".length)
          const candidate = path.join(destDir, `${sub}.js`)
          if (fs.existsSync(candidate)) {
            if (DEBUG) console.log(`[resolver:noir-contracts-v5] ${moduleName} -> ${candidate}`)
            return { type: "sourceFile", filePath: candidate }
          }
        }
      } catch {
        // Fall through to default resolver
      }
    }

    // @aztec/kv-store uses package `imports` maps (#msgpackr / #ordered-binary)
    // that Metro doesn't honor for these `#` specifiers, so emulate the
    // browser/react-native condition here.
    if (moduleName === "#msgpackr") {
      // kv-store's browser target: msgpackr's `./index-no-eval` export →
      // dist/index-no-eval.cjs, a pre-bundled single-file eval-free build. RN
      // has no eval, and the single file avoids the multi-file `index.js`
      // circular-init crash (`class Packr extends Unpackr` sees undefined under
      // Metro's evaluation order).
      return defaultResolver(context, "msgpackr/index-no-eval", platform)
    }
    if (moduleName === "#ordered-binary") {
      // Browser condition → kv-store's own RN-safe shim; anchor it off the
      // importing module's kv-store package root.
      const marker = "/@aztec/kv-store/"
      const origin = context.originModulePath || ""
      const idx = origin.indexOf(marker)
      if (idx !== -1) {
        const shim = path.join(
          origin.slice(0, idx + marker.length - 1),
          "dest/sqlite-opfs/internal/ordered-binary-browser.js",
        )
        if (require("fs").existsSync(shim)) {
          return { type: "sourceFile", filePath: shim }
        }
      }
      return defaultResolver(context, "ordered-binary", platform)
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
      // @obsidion/core subpath exports — leaf workspace package with no
      // mobile-specific override needed. Map all subpaths to source so
      // Metro doesn't fall through to the package.json exports map (dist/).
      // `oxide` is reached transitively via @obsidion/contracts'
      // OxideEnvRegistryClient (the canonical manifest extractor).
      "@obsidion/core/types": "../../../core/src/types/index.ts",
      "@obsidion/core/constants": "../../../core/src/constants/index.ts",
      "@obsidion/core/oxide": "../../../core/src/oxide/index.ts",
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

    // `@hpke/common` re-exports `hmac` and `sha256` (inlined noble-hashes,
    // pure JS) that `mocks/hpke-core-mobile.js` consumes to rebuild the HKDF
    // path without WebCrypto. The shim sits at `wallet-mobile/mocks/` and
    // `wallet-mobile/node_modules/@hpke/` only symlinks `dhkem-x25519`, so a
    // plain `require("@hpke/common")` from the shim can't reach the package
    // via the usual node_modules walk. Route the bare specifier directly to
    // the ESM entry. Same UMD-vs-ESM concern as `@hpke/dhkem-x25519` below —
    // the script entry's top-level `require` is inside a UMD factory function
    // and Metro's static graph builder can't see through it.
    if (moduleName === "@hpke/common") {
      const fs = require("fs")
      // Mobile workspace .pnpm store first (packages/mobile/node_modules/.pnpm),
      // root workspace store as a fallback (node_modules/.pnpm at repo root).
      const candidates = [
        path.resolve(
          __dirname,
          "../../node_modules/.pnpm/@hpke+common@1.10.1/node_modules/@hpke/common/esm/mod.js",
        ),
        path.resolve(
          __dirname,
          "../../../../node_modules/.pnpm/@hpke+common@1.10.1/node_modules/@hpke/common/esm/mod.js",
        ),
      ]
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          if (DEBUG) console.log(`[resolver:hpke-common] ${moduleName} -> ${candidate}`)
          return { type: "sourceFile", filePath: candidate }
        }
      }
    }

    // `@hpke/dhkem-x25519` ships both an ESM (`esm/mod.js`) and a CJS UMD
    // (`script/mod.js`) entry. With `unstable_enablePackageExports=true` and
    // `conditionNames=["react-native","browser","require"]`, Metro picks the
    // CJS UMD entry, whose top-level `require("./src/dhkemX25519.js")` is
    // wrapped inside a UMD factory function. Metro's static module-graph
    // builder can't see through the wrapper, so the inner file is never
    // bundled and the wrapper throws "Requiring unknown module" at runtime.
    // The ESM entry uses top-level `export from "./src/…"` which Metro picks
    // up statically. Route the bare specifier directly to the ESM entry so
    // both `mod.js` and its `src/*` siblings end up in the bundle.
    if (moduleName === "@hpke/dhkem-x25519") {
      const fs = require("fs")
      const candidates = [
        path.resolve(
          __dirname,
          "../node_modules/@hpke/dhkem-x25519/esm/mod.js",
        ),
        path.resolve(
          __dirname,
          "../../node_modules/@hpke/dhkem-x25519/esm/mod.js",
        ),
      ]
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          if (DEBUG) console.log(`[resolver:hpke-dhkem-x25519] ${moduleName} -> ${candidate}`)
          return { type: "sourceFile", filePath: candidate }
        }
      }
    }

    // `@zkpassport/poseidon2` (the email-paylink commitment hash) ships an ESM
    // (`dist/esm/index.js`) and a CJS esbuild bundle (`dist/cjs/index.cjs`). With
    // `unstable_enablePackageExports=true` + `conditionNames=["react-native",
    // "browser","require"]`, Metro picks the CJS bundle, whose `__export`/
    // `__toCommonJS` wrapper Metro's static graph can't see through — the inner
    // `bn254/*` modules never bundle and `poseidon2Hash` is `undefined` at runtime
    // ("undefined is not a function" on email paylink create; direct paylink hashes
    // to 0n and never hits it). The ESM entry uses top-level `import`/`export from`
    // Metro resolves statically — route the bare specifier there. Same class as
    // `@hpke/dhkem-x25519` above.
    if (moduleName === "@zkpassport/poseidon2") {
      const fs = require("fs")
      const candidates = [
        path.resolve(
          __dirname,
          "../../node_modules/.pnpm/@zkpassport+poseidon2@0.6.2/node_modules/@zkpassport/poseidon2/dist/esm/index.js",
        ),
        path.resolve(
          __dirname,
          "../../../../node_modules/.pnpm/@zkpassport+poseidon2@0.6.2/node_modules/@zkpassport/poseidon2/dist/esm/index.js",
        ),
      ]
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          if (DEBUG) console.log(`[resolver:zkpassport-poseidon2] ${moduleName} -> ${candidate}`)
          return { type: "sourceFile", filePath: candidate }
        }
      }
    }

    // `@hpke/core`'s `DhkemX25519HkdfSha256` requires WebCrypto X25519, which
    // Hermes lacks and react-native-quick-crypto does not implement. Redirect
    // module-name `@hpke/core` to a thin shim that re-exports the real package
    // with `DhkemX25519HkdfSha256` swapped for the pure-JS variant from
    // `@hpke/dhkem-x25519`. The shim itself does `require("@hpke/core")` — we
    // detect that reentry via `context.originModulePath` and fall through to
    // the default resolver so the real package loads instead of looping. See
    // mocks/hpke-core-mobile.js for the rationale.
    if (moduleName === "@hpke/core") {
      const shimPath = path.resolve(__dirname, "../mocks/hpke-core-mobile.js")
      if (context.originModulePath !== shimPath) {
        if (DEBUG) console.log(`[resolver:hpke-core-mobile] ${moduleName} -> ${shimPath}`)
        return { type: "sourceFile", filePath: shimPath }
      }
    }

    // Attestation now lives under `@oxide/oxide-lib/attestation/*` (the
    // standalone `@oxide/tee-attestation` package was folded into oxide-lib
    // on oxide `main`). Most of these subpaths are pure Zod / foundation
    // code the mobile runtime legitimately needs and must resolve to the
    // vendored `dest/`:
    //   - `attestation/attestation_data.js` — the result schema
    //     `oxide-lib/codec.js` references for the `getAttestation` RPC.
    //     Without it `RPC_METHODS.getAttestation.result` is `undefined`
    //     and `RemoteTeeSigner.connect` throws "Cannot read property
    //     'parseAsync' of undefined" before reaching the enclave.
    //   - `attestation/{pcr0,user_data,cabundle}.js` and
    //     `attestation/nitro_attestation/parsers.js` — pure
    //     foundation/Zod parsers (no Node stdlib); they resolve via the
    //     general `@oxide/*` handler below, no special case.
    // Exactly one subpath pulls Node stdlib and must be gated:
    //   - `attestation/nitro_attestation/verify_nitro_attestation.js` —
    //     uses `node:crypto`'s X509Certificate / verify. Re-exported via
    //     `attestation/verify_tee_attestation.js` → `verifyTeeAttestation`,
    //     but no mobile-reachable code calls it; the wallet trusts the
    //     on-chain TEE binding instead of re-verifying COSE_Sign1
    //     attestations client-side. Mock it so a bare import builds and a
    //     stray runtime call fails loudly.
    // (The test-attestation generator that used `node:crypto`/`fs`/
    // `child_process` moved out of the mobile runtime. The
    // `attestation/fixtures/` dir is now data files only, imported solely by
    // oxide's own tests, so there's no importable module to gate.)
    // See mocks/oxide-tee-attestation-mock.js for the rationale.
    if (
      moduleName.startsWith(
        "@oxide/oxide-lib/attestation/nitro_attestation/verify_nitro_attestation",
      )
    ) {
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

    // Expo 55 / RN 0.83: Metro async chunks from `import()` never get HMRClient.setup()
    // ("Expected HMRClient.setup() call at startup"). `@aztec/pxe/client/lazy` loads
    // protocol-contract JSON via dynamic import during PXE.create — rewrite to the
    // statically-bundled entry so FeeJuice/etc. stay in the primary bundle.
    if (moduleName === "@aztec/pxe/client/lazy") {
      if (DEBUG) console.log(`[resolver:pxe-bundle] ${moduleName} -> @aztec/pxe/client/bundle`)
      return defaultResolver(context, "@aztec/pxe/client/bundle", platform)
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
