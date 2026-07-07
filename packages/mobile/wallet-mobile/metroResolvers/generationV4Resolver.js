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
  `${path.sep}generations${path.sep}v4${path.sep}`,
]

const DEFAULT_V4_ROOT = path.resolve(__dirname, "../../generations/v4")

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

  const pkgDir = path.join(v4Root, "node_modules", pkg)
  const pkgJsonPath = path.join(pkgDir, "package.json")
  if (!fs.existsSync(pkgJsonPath)) {
    if (DEBUG) console.log(`[resolver:gen-v4] MISS ${moduleName} (no v4 install of ${pkg})`)
    return null
  }

  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"))
  let resolved = null
  if (pkgJson.exports && pkgJson.exports[subpath]) {
    resolved = resolveExportEntry(pkgDir, pkgJson.exports[subpath])
  }
  if (!resolved && subpath === ".") {
    const main = pkgJson.main || "index.js"
    const mainPath = path.resolve(pkgDir, main)
    if (fs.existsSync(mainPath)) resolved = mainPath
  }
  if (!resolved) {
    // subpath without exports entry: try direct file / index
    const base = path.join(pkgDir, subpath === "." ? "" : subpath.slice(2))
    for (const candidate of [base + ".js", path.join(base, "index.js")]) {
      if (fs.existsSync(candidate)) {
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

module.exports = { resolveV4Generation, isV4Origin, DEFAULT_V4_ROOT }
