/**
 * Origin-path-scoped v4 generation resolver.
 *
 * Two Aztec stacks coexist in one Metro bundle only under distinct physical
 * installs. The v4 stack lives under packages/mobile/generations/v4 (its
 * node_modules holds v4 copies of every versioned package — the @aztec native
 * forks and the frozen @obsidion/@oxide snapshot — which the shared v5
 * workspace copies must never leak into). This rule fires only when the
 * importing module is part of the v4 generation and resolves the versioned
 * scopes (@aztec, @obsidion, @oxide) into the v4 root. Other scopes (react,
 * react-native, polyfills) stay shared.
 *
 * Transitivity is load-bearing: any module this rule resolves lives under the
 * v4 root, so its own imports have originModulePath under the root and the
 * rule keeps applying — v4's internal @aztec/foundation import lands on the v4
 * copy, not the shared fork, and the frozen sdk's @obsidion/contracts import
 * lands on the v4 snapshot.
 */
const path = require("path")
const fs = require("fs")

const DEBUG = process.env.METRO_RESOLVER_DEBUG === "1"

// Scopes whose resolution is version-specific: the v4 generation carries its
// own frozen copies, so a v4-origin import of any of these must land in the v4
// root, never on the shared v5 workspace copy.
const V4_REWRITE_SCOPES = ["@aztec/", "@obsidion/", "@oxide/"]

// A module belongs to the v4 generation when it lives under either root.
const V4_ORIGIN_MARKERS = [
  `${path.sep}obsidion${path.sep}sdk-mobile-v4${path.sep}`,
  // The v4 kernel-prover wrapper (proving sibling of sdk-mobile-v4); its
  // @aztec/bb.js import must hit the native-fork shadow, not the shared v5
  // workspace resolution.
  `${path.sep}obsidion${path.sep}prover-mobile-v4${path.sep}`,
  `${path.sep}generations${path.sep}v4${path.sep}`,
  // The v4 native-crypto graft lives outside the v4 root; mark it so its own
  // @aztec/foundation/* imports (Fr, serialize, buffer, …) route back to the v4
  // tree, keeping v4 field types + zod-v3 schemas.
  `${path.sep}aztec${path.sep}foundation-v4${path.sep}`,
]

const DEFAULT_V4_ROOT = path.resolve(__dirname, "../../generations/v4")

// Native-fork SHADOW (U4). The v4 tree's node_modules carries the upstream
// Node/WASM proving packages, which can't run on device: @aztec/bb.js pulls a
// native socket backend that imports node net/fs/child_process (Metro's
// builtin mocks then trip `_interopNamespace`), and acvm/noirc ship WASM.
// Resolve these v4-origin imports to the shared mobile JSI forks instead of the
// v4 root — the SAME forks the v5 stack uses via pnpm.overrides. bb crypto is
// generation-agnostic so this boots correctly today; the v4-pinned native
// proving (bb-rn-v4 etc.) repoints here once those forks are packaged.
const NATIVE_FORK_SHADOW_DIRS = {
  "@aztec/bb.js": path.resolve(__dirname, "../../aztec/bb-rn.js"),
  "@aztec/noir-acvm_js": path.resolve(__dirname, "../../noir/acvm_rn_js"),
  "@aztec/noir-noirc_abi": path.resolve(__dirname, "../../noir/noirc_abi_rn"),
  // Not a native fork, but the same shadow mechanics: proving-progress is a
  // process-wide event singleton the UI subscribes to. A v4-origin import must
  // land on the SAME live module instance (not the v4 root's frozen copy) or
  // v4 proving-stage events never reach the proving modal.
  "@obsidion/proving-progress": path.resolve(__dirname, "../../../proving-progress"),
}

// Foundation CRYPTO graft (U4). @aztec/foundation is NOT whole-package shadowed:
// its schemas are zod-v3 and its Fr is v4, both of which v4 @aztec/stdlib depends
// on (the v5 fork is zod-v4 → `keyValidator._parse is not a function`). Only the
// bb-dependent crypto — which the v4 upstream runs through a broken
// self→BarretenbergSync (WASM) branch — is replaced by native modules grafted
// from the v5 fork, but importing v4 Fr/serialize via @aztec/foundation/* (routed
// back to the v4 tree). Everything else in foundation stays on the v4 install.
const FOUNDATION_V4_CRYPTO_DIR = path.resolve(__dirname, "../../aztec/foundation-v4/src/crypto")
const FOUNDATION_V4_CRYPTO = new Set([
  "poseidon",
  "pedersen",
  "grumpkin",
  "ecdsa",
  "keccak",
  "schnorr",
  "aes128",
  "secp256k1",
  "bn254",
  "keys",
  "random",
])

function isV4Origin(originModulePath, v4Root = DEFAULT_V4_ROOT) {
  if (!originModulePath) return false
  // Anything under the active v4 root is v4-origin by definition — this is
  // what makes resolution transitive (a module we resolved INTO the root
  // keeps resolving its own imports there). Markers cover the wrapper
  // sources, which live outside the root.
  if (originModulePath.startsWith(v4Root + path.sep)) return true
  return V4_ORIGIN_MARKERS.some((marker) => originModulePath.includes(marker))
}

/** Walk a package.json exports entry to a concrete file path, or null. */
function resolveExportEntry(pkgDir, entry) {
  const target =
    typeof entry === "string" ? entry : entry && (entry.default || entry.require || entry.import)
  if (!target) return null
  const resolved = path.resolve(pkgDir, target)
  return fs.existsSync(resolved) ? resolved : null
}

/**
 * Expand exports["./*"] (e.g. "./dest/*") against a subpath like
 * "./token_operations_collector.js". Real @oxide packages ship only this
 * wildcard — exact-key lookup misses and used to fall through to shared
 * vendor/oxide (nightly Fr), breaking v4 exit's collectTokenEffects remint.
 */
function resolveWildcardExport(pkgDir, exportsField, subpath) {
  if (!exportsField || subpath === ".") return null
  const wildcard = exportsField["./*"]
  if (!wildcard) return null
  const pattern =
    typeof wildcard === "string" ? wildcard : wildcard.default || wildcard.require || wildcard.import
  if (typeof pattern !== "string" || !pattern.includes("*")) return null
  const expanded = pattern.replace("*", subpath.slice(2))
  return resolveExportEntry(pkgDir, expanded)
}

/**
 * Resolve a versioned-scope import from a v4-origin module into the v4 physical
 * install. Returns a Metro resolution or null (fall through to shared rules).
 */
function resolveV4Generation(context, moduleName, options = {}) {
  const v4Root = options.v4Root || DEFAULT_V4_ROOT
  if (!isV4Origin(context && context.originModulePath, v4Root)) return null

  if (!V4_REWRITE_SCOPES.some((scope) => moduleName.startsWith(scope))) return null

  // Split "@aztec/foundation/fields" -> pkg "@aztec/foundation", subpath "./fields"
  const parts = moduleName.split("/")
  const pkg = parts.slice(0, 2).join("/")
  const subpath = parts.length > 2 ? "./" + parts.slice(2).join("/") : "."

  // Foundation crypto graft: @aztec/foundation/crypto/<bb-dep> -> the native v4
  // crypto module. Only the grafted set; every other foundation subpath (schemas,
  // curves, serialize, …) falls through to the v4 install below.
  if (pkg === "@aztec/foundation" && subpath.startsWith("./crypto/")) {
    const mod = subpath.slice("./crypto/".length).split("/")[0]
    const cryptoDir = options.foundationV4CryptoDir || FOUNDATION_V4_CRYPTO_DIR
    const graftSet = options.foundationV4Crypto || FOUNDATION_V4_CRYPTO
    if (graftSet.has(mod)) {
      const entry = path.join(cryptoDir, mod, "index.ts")
      if (fs.existsSync(entry)) {
        if (DEBUG) console.log(`[resolver:gen-v4] ${moduleName} -> ${entry} (foundation-v4 crypto)`)
        return { type: "sourceFile", filePath: entry }
      }
    }
  }

  // Native-fork shadow: proving packages resolve to the mobile JSI fork, not the
  // v4 root's Node/WASM copy. Everything else routes into generations/v4.
  const nativeForkShadowDirs = options.nativeForkShadowDirs || NATIVE_FORK_SHADOW_DIRS
  const shadowDir = nativeForkShadowDirs[pkg]
  const pkgDir = shadowDir || path.join(v4Root, "node_modules", pkg)
  const pkgJsonPath = path.join(pkgDir, "package.json")
  // Misses return null: the caller (createCustomResolver) lets Metro's default
  // walk-up try, accepts only in-v4-tree results (covers npm's nested installs and
  // exports shapes this mini-resolver doesn't model), and fails the bundle on any
  // resolution landing outside — the mega_vk_as_fields 4064-vs-4576 cross-wire.
  if (!fs.existsSync(pkgJsonPath)) {
    if (DEBUG)
      console.log(
        `[resolver:gen-v4] MISS ${moduleName} (no ${shadowDir ? "fork" : "v4 install"} of ${pkg})`,
      )
    return null
  }

  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"))
  let resolved = null
  // Node supports both `"exports": "./dest/index.js"` (string) and
  // `"exports": { ".": "./dest/index.js" }` (map). key-store / merkle-tree in
  // the v4 install use the string form — treating exports as a map only made
  // `exports["."]` miss and fail-loud despite dest/index.js being on disk.
  if (typeof pkgJson.exports === "string") {
    if (subpath === ".") resolved = resolveExportEntry(pkgDir, pkgJson.exports)
  } else if (pkgJson.exports && pkgJson.exports[subpath]) {
    resolved = resolveExportEntry(pkgDir, pkgJson.exports[subpath])
  }
  if (!resolved && pkgJson.exports && typeof pkgJson.exports === "object") {
    resolved = resolveWildcardExport(pkgDir, pkgJson.exports, subpath)
  }
  if (!resolved && subpath === ".") {
    const main = pkgJson.main || "index.js"
    const mainPath = path.resolve(pkgDir, main)
    if (fs.existsSync(mainPath)) resolved = mainPath
  }
  if (!resolved && subpath !== ".") {
    // Exact export / wildcard missed: try package root and dest/ (oxide layout).
    const rest = subpath.slice(2)
    const candidates = [path.join(pkgDir, rest), path.join(pkgDir, "dest", rest)]
    if (!rest.endsWith(".js")) {
      candidates.push(path.join(pkgDir, rest + ".js"), path.join(pkgDir, "dest", rest + ".js"))
      candidates.push(path.join(pkgDir, rest, "index.js"), path.join(pkgDir, "dest", rest, "index.js"))
    } else {
      // rest already ends in .js — also try sibling index if rest named a dir-like path
      candidates.push(path.join(pkgDir, rest.replace(/\.js$/, ""), "index.js"))
    }
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        resolved = candidate
        break
      }
    }
  }

  if (!resolved) {
    if (DEBUG) console.log(`[resolver:gen-v4] MISS ${moduleName} (no file for ${subpath})`)
    return null
  }
  if (DEBUG) console.log(`[resolver:gen-v4] ${moduleName} -> ${resolved}`)
  return { type: "sourceFile", filePath: resolved }
}

/**
 * Anchor oxide refund-circuit JSON imports. `refund-proof/dest/<c>/artifact.js`
 * imports `../../../../noir-projects/<c>/target/<c>.json` — Metro otherwise
 * mis-anchors onto vendor/oxide. Prefer the v4 snapshot ONLY when the importer
 * is the frozen v4 refund-proof package (the dual-ABI PublicKeys shape); every
 * other origin — including other v4-tree modules — stays on vendor.
 */
function resolveOxideCircuitJson(context, moduleName, options = {}) {
  const match = typeof moduleName === "string"
    ? moduleName.match(/(?:^|\/)noir-projects\/([^/]+)\/target\/([^/]+\.json)$/)
    : null
  if (!match) return null

  const circuitRel = path.join(match[1], "target", match[2])
  const origin = context && context.originModulePath
  const v4Root = options.v4Root || DEFAULT_V4_ROOT
  const candidates = []
  // Explicit: only the v4 snapshot's refund-proof artifact needs the frozen
  // circuit ABI (npk_m points). Do not broaden to all isV4Origin importers.
  if (origin && origin.startsWith(v4Root + path.sep) && origin.includes(`${path.sep}refund-proof${path.sep}`)) {
    candidates.push(path.join(v4Root, "oxide", "noir-projects", circuitRel))
  }
  const vendorRoot =
    options.vendorOxideNoirProjects ||
    path.resolve(__dirname, "../../../../vendor/oxide/noir-projects")
  candidates.push(path.join(vendorRoot, circuitRel))

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      if (DEBUG) console.log(`[resolver:oxide-circuit] ${moduleName} -> ${candidate}`)
      return { type: "sourceFile", filePath: candidate }
    }
  }
  return null
}

const STUB_ARTIFACT_RE =
  /(?:^|\/)(SimulatedSchnorrAccount|SimulatedEcdsaAccount|StubSchnorrAccount|StubEcdsaAccount)(?:\.json)?$/

/**
 * Resolve @aztec/accounts stub JSON for Metro.
 *
 * `@aztec/accounts/.../stub/{schnorr,ecdsa}/lazy.js` does a relative dynamic
 * `import('../../../artifacts/<Name>.json')`. Under package-exports + pnpm
 * that path often mis-anchors, so Metro can't find the file and we intercept
 * by basename. A naive fallback to the newest root `.pnpm/@aztec+accounts@*`
 * picks the nightly (v5, VK 4576) even when the importer is v4-origin — then
 * BBRNV4 dies with `mega_vk_as_fields: expected 4064, got 4576` on the first
 * stub registration after ObsidionAccountAlphaSimulated (paylink create).
 *
 * v4-origin importers therefore pin to `generations/v4/.../accounts/artifacts`
 * before any re-anchor / root-pnpm fallback.
 */
function resolveAccountsStubArtifact(context, moduleName, options = {}) {
  const match = typeof moduleName === "string" ? moduleName.match(STUB_ARTIFACT_RE) : null
  if (!match) return null

  const artifactName = match[1]
  const fsImpl = options.fs || fs
  const v4Root = options.v4Root || DEFAULT_V4_ROOT
  const repoRoot = options.repoRoot || path.resolve(__dirname, "../../../..")

  if (isV4Origin(context && context.originModulePath, v4Root)) {
    const v4Candidate = path.join(
      v4Root,
      "node_modules",
      "@aztec",
      "accounts",
      "artifacts",
      `${artifactName}.json`,
    )
    if (fsImpl.existsSync(v4Candidate)) {
      if (DEBUG) console.log(`[resolver:accounts-stub] v4 ${moduleName} -> ${v4Candidate}`)
      return { type: "sourceFile", filePath: v4Candidate }
    }
  }

  const reanchoredIdx = moduleName.indexOf("node_modules/")
  if (reanchoredIdx !== -1) {
    const reanchored = path.join(repoRoot, moduleName.slice(reanchoredIdx))
    const withExt = reanchored.endsWith(".json") ? reanchored : `${reanchored}.json`
    if (fsImpl.existsSync(withExt)) {
      if (DEBUG) console.log(`[resolver:accounts-stub] reanchor ${moduleName} -> ${withExt}`)
      return { type: "sourceFile", filePath: withExt }
    }
  }

  const pnpmRoot = options.pnpmRoot || path.join(repoRoot, "node_modules", ".pnpm")
  try {
    const candidate = fsImpl
      .readdirSync(pnpmRoot)
      .filter((e) => e.startsWith("@aztec+accounts@"))
      .sort()
      .reverse()
      .map((dir) =>
        path.join(pnpmRoot, dir, "node_modules", "@aztec", "accounts", "artifacts", `${artifactName}.json`),
      )
      .find((p) => fsImpl.existsSync(p))
    if (candidate) {
      if (DEBUG) console.log(`[resolver:accounts-stub] pnpm ${moduleName} -> ${candidate}`)
      return { type: "sourceFile", filePath: candidate }
    }
  } catch {
    // Fall through
  }
  return null
}

module.exports = {
  resolveV4Generation,
  isV4Origin,
  resolveOxideCircuitJson,
  resolveAccountsStubArtifact,
  DEFAULT_V4_ROOT,
  V4_REWRITE_SCOPES,
}
