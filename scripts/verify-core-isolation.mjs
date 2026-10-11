#!/usr/bin/env node
/**
 * Verifies that @obsidion/core's compiled output does not transitively pull
 * contract artifacts or other heavy runtime code. Forbidden paths it must
 * never resolve are listed in FORBIDDEN_PATTERNS below.
 *
 * Walks the require graph from every public subpath entry point (./types,
 * ./constants, ./oxide, ./rate-limit) using Node's createRequire and a small recursive
 * resolver. No bundler dependency. Designed to run after
 * `pnpm --filter @obsidion/core build`.
 *
 * Exit 0 if isolation holds, 1 with a printed import chain if any forbidden
 * path is reached.
 */
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { dirname, resolve as pathResolve } from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = pathResolve(__dirname, "..")

const ENTRY_POINTS = [
  pathResolve(REPO_ROOT, "packages/core/dist/types/index.js"),
  pathResolve(REPO_ROOT, "packages/core/dist/constants/index.js"),
  pathResolve(REPO_ROOT, "packages/core/dist/oxide/index.js"),
  pathResolve(REPO_ROOT, "packages/core/dist/rate-limit/index.js"),
]

const FORBIDDEN_PATTERNS = [
  /\/@obsidion\/contracts\/dist\/artifacts\//,
  /\/@obsidion\/contracts\/dist\//,
  /\/@obsidion\/sdk\/dist\//,
  /\/@aztec\/[^/]+\/dest\//,
]

// Match ESM and CJS specifiers in compiled output. tsc's NodeNext output
// uses static `import ... from "specifier"` and dynamic `await import("…")`.
// We intentionally do NOT match `require(…)` since tsc never emits it for
// `module: NodeNext`, but include it as a safety net for hand-edited code.
const SPECIFIER_PATTERNS = [
  /\bimport\s+[^"';]*\bfrom\s+["']([^"']+)["']/g,
  /\bimport\s+["']([^"']+)["']/g, // bare import (side-effect)
  /\bexport\s+[^"';]*\bfrom\s+["']([^"']+)["']/g,
  /\bawait\s+import\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
]

const MAX_DEPTH = 50
const visited = new Map() // resolvedPath -> depth seen

function extractSpecifiers(source) {
  const specs = new Set()
  for (const re of SPECIFIER_PATTERNS) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(source)) !== null) {
      if (m[1]) specs.add(m[1])
    }
  }
  return [...specs]
}

function isNodeBuiltin(spec) {
  return spec.startsWith("node:") ||
    /^(fs|path|url|os|crypto|stream|util|events|http|https|net|child_process|module|tty|assert|buffer|zlib|querystring|process)(\/.+)?$/.test(spec)
}

function checkForbidden(path, chain) {
  for (const re of FORBIDDEN_PATTERNS) {
    if (re.test(path)) {
      console.error(`FAIL: @obsidion/core resolution touches forbidden path:`)
      console.error(`  ${path}`)
      console.error(`Import chain:`)
      for (const link of chain) console.error(`  → ${link}`)
      process.exit(1)
    }
  }
}

function walk(entryPath, depth = 0, chain = []) {
  if (depth > MAX_DEPTH) {
    console.error(`FAIL: recursion depth exceeded ${MAX_DEPTH} at ${entryPath}`)
    process.exit(1)
  }
  if (visited.has(entryPath)) return
  visited.set(entryPath, depth)
  const localChain = [...chain, entryPath]
  checkForbidden(entryPath, localChain)

  let source
  try {
    source = readFileSync(entryPath, "utf8")
  } catch (err) {
    // Files we can't read are typically Node builtins or virtual modules —
    // no specifiers to walk into. Safe to skip.
    return
  }

  const requireFromHere = createRequire(entryPath)
  const specifiers = extractSpecifiers(source)
  for (const spec of specifiers) {
    if (isNodeBuiltin(spec)) continue
    let resolved
    try {
      resolved = requireFromHere.resolve(spec)
    } catch (err) {
      // Type-only modules and other unresolvables (e.g. `@types/*` references
      // that don't survive compilation) — skip silently.
      continue
    }
    walk(resolved, depth + 1, localChain)
  }
}

console.log("Verifying @obsidion/core isolation…")
for (const entry of ENTRY_POINTS) walk(entry)
console.log(`PASS: walked ${visited.size} files, no forbidden paths reached.`)
