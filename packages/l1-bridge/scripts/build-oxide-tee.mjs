#!/usr/bin/env node
// Build glue (oxide-integration.md §3.3 row 3): @obsidion/l1-bridge,
// @obsidion/sdk, and @obsidion/bridge-relayer import from `@oxide/*`
// vendored packages via their `"./*": "./dest/*"` exports maps, so each
// package's dest/ must exist before tsc / vitest run.
//
// The vendored yarn-project packages have a yarn `packageManager`
// declaration that prevents `pnpm --filter` from running their build scripts.
// We compile each directly with the locally-hoisted tsc instead.
//
// Phase 4 builds the full subset needed by oxide-client::submit():
//   1. `yarn install` inside vendor/oxide/l1-contracts (pulls @aztec/l1-artifacts
//      whose sources @oxide/l1-contracts and TEEPortal.sol consume via remappings).
//   2. `forge build` inside vendor/oxide/l1-contracts/lib/nitro-validator/
//      (produces CertManager.json + NitroValidator.json that gen_abis.mjs reads).
//   3. `forge build` inside vendor/oxide/l1-contracts/ (TEEPortal artifacts).
//   4. `node gen_abis.mjs` inside vendor/oxide/yarn-project/l1-contracts/
//      (emits src/abis/*.ts from the Foundry JSON).
//   5. Stub `vendor/oxide/noir-projects/asserted_token_escape_door/target/
//      asserted_token_escape_door.json` — needed only because oxide-client's
//      index re-exports forced_exit.ts which JSON-imports this. We never
//      invoke the frozen-archive path in this PR; runtime values are unused.
//   6. tsc-build each yarn-project/ package in topological order.
//
// Steps 1-5 are gated by sentinel files so subsequent runs short-circuit;
// the script is idempotent and a full from-cold run is ~60-120s.

import { execFileSync } from "node:child_process"
import { existsSync, statSync, readdirSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, "../../..")
const VENDOR_ROOT = resolve(REPO_ROOT, "vendor/oxide")
const YARN_PROJECT = resolve(VENDOR_ROOT, "yarn-project")
const L1_CONTRACTS = resolve(VENDOR_ROOT, "l1-contracts")
const NITRO = resolve(L1_CONTRACTS, "lib/nitro-validator")

// Sentinel files that mark each upstream-build step as done.
const SENTINELS = {
  yarnInstall: resolve(L1_CONTRACTS, "node_modules/.yarn-state.yml"),
  nitroForge: resolve(NITRO, "out/CertManager.sol/CertManager.json"),
  l1Forge: resolve(L1_CONTRACTS, "out/TEEPortal.sol/TEEPortal.json"),
  abis: resolve(YARN_PROJECT, "l1-contracts/src/abis/TEEPortal.ts"),
  escapeDoorArtifact: resolve(
    VENDOR_ROOT,
    "noir-projects/asserted_token_escape_door/target/asserted_token_escape_door.json",
  ),
}

// Topological order: leaves first.
const PACKAGES = [
  "tee-attestation",
  "l1-contracts",
  "escape-door-proof",
  "tee",
  "oxide-client",
]

function newestMtime(dir) {
  let newest = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = resolve(dir, entry.name)
    const m = entry.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs
    if (m > newest) newest = m
  }
  return newest
}

function run(cmd, args, cwd) {
  console.error(`> ${cmd} ${args.join(" ")}   (cwd: ${cwd})`)
  execFileSync(cmd, args, { cwd, stdio: "inherit" })
}

// --- Upstream-build steps (idempotent) -------------------------------------

if (!existsSync(SENTINELS.yarnInstall)) {
  console.error("vendor/oxide/l1-contracts: yarn install (pulls @aztec/l1-artifacts)")
  run("yarn", ["install"], L1_CONTRACTS)
}

if (!existsSync(SENTINELS.nitroForge)) {
  console.error("vendor/oxide/l1-contracts/lib/nitro-validator: forge build")
  run("forge", ["build"], NITRO)
}

if (!existsSync(SENTINELS.l1Forge)) {
  console.error("vendor/oxide/l1-contracts: forge build")
  run("forge", ["build"], L1_CONTRACTS)
}

if (!existsSync(SENTINELS.abis)) {
  console.error("vendor/oxide/yarn-project/l1-contracts: gen_abis.mjs")
  run("node", ["scripts/gen_abis.mjs"], resolve(YARN_PROJECT, "l1-contracts"))
}

if (!existsSync(SENTINELS.escapeDoorArtifact)) {
  console.error("Stubbing asserted_token_escape_door.json (Phase 6 frozen-archive path; unused here)")
  mkdirSync(dirname(SENTINELS.escapeDoorArtifact), { recursive: true })
  writeFileSync(SENTINELS.escapeDoorArtifact, "{}\n")
}

// --- tsc build per package -------------------------------------------------

// Resolve a tsc binary from any sibling workspace that has typescript hoisted.
// We avoid `pnpm exec tsc` because the vendored yarn-project package.json
// pins `packageManager: yarn@*` which makes pnpm bail.
const tscCandidates = [
  resolve(REPO_ROOT, "node_modules/.bin/tsc"),
  resolve(REPO_ROOT, "packages/core/node_modules/.bin/tsc"),
  resolve(REPO_ROOT, "packages/l1-bridge/node_modules/.bin/tsc"),
]
const tsc = tscCandidates.find((p) => existsSync(p))
if (!tsc) {
  console.error("ERROR: no hoisted tsc binary found; run `pnpm install` first.")
  process.exit(1)
}

for (const pkg of PACKAGES) {
  const dir = resolve(YARN_PROJECT, pkg)
  const dest = resolve(dir, "dest")
  const src = resolve(dir, "src")
  if (existsSync(dest) && newestMtime(src) <= newestMtime(dest)) {
    continue
  }
  console.error(`Building @oxide/${pkg} dest/ ...`)
  execFileSync(tsc, ["-p", resolve(dir, "tsconfig.json")], { stdio: "inherit" })
}
