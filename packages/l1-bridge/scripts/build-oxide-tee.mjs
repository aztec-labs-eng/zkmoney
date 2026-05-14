#!/usr/bin/env node
// Phase 0/1 build glue (oxide-integration.md §3.3 row 3): @obsidion/l1-bridge
// imports `@oxide/tee/oxide/content_hash` via the package's exports map
// `"./*": "./dest/*"`, so dest/ must exist before tsc / vitest run.
//
// The vendored package has a yarn `packageManager` declaration in
// vendor/oxide/yarn-project/package.json that prevents `pnpm --filter @oxide/tee build`
// from running. We compile it directly with the locally-hoisted tsc instead.
//
// Idempotent: re-uses dest/ if the source mtimes are older.

import { execFileSync } from "node:child_process"
import { existsSync, statSync, readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, "../../..")
const TEE_DIR = resolve(REPO_ROOT, "vendor/oxide/yarn-project/tee")
const DEST = resolve(TEE_DIR, "dest")
const SRC = resolve(TEE_DIR, "src")

function newestMtime(dir) {
  let newest = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = resolve(dir, entry.name)
    const m = entry.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs
    if (m > newest) newest = m
  }
  return newest
}

if (existsSync(DEST) && newestMtime(SRC) <= newestMtime(DEST)) {
  // dest/ is up-to-date with src/ — skip rebuild.
  process.exit(0)
}

// Resolve a tsc binary from any sibling workspace that has typescript hoisted.
// We avoid `pnpm exec tsc` because the vendored yarn-project package.json
// pins `packageManager: yarn@*` which makes pnpm bail.
const candidates = [
  resolve(REPO_ROOT, "node_modules/.bin/tsc"),
  resolve(REPO_ROOT, "packages/core/node_modules/.bin/tsc"),
  resolve(REPO_ROOT, "packages/l1-bridge/node_modules/.bin/tsc"),
]
const tsc = candidates.find((p) => existsSync(p))
if (!tsc) {
  console.error("ERROR: no hoisted tsc binary found; run `pnpm install` first.")
  process.exit(1)
}

console.error("Building @oxide/tee dest/ ...")
execFileSync(tsc, ["-p", resolve(TEE_DIR, "tsconfig.json")], { stdio: "inherit" })
