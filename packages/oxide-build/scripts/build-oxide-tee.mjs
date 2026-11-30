#!/usr/bin/env node
// Build glue for vendored `@oxide/*` packages. Workspace packages import these
// via `"./*": "./dest/*"` exports maps, so each package's dest/ must exist
// before tsc / vitest run.
//
// The vendored yarn-project packages have a yarn `packageManager`
// declaration that prevents `pnpm --filter` from running their build scripts.
// We compile each directly with the locally-hoisted tsc instead.
//
// Builds the full subset needed by oxide-client::submit():
//   1. `yarn install` inside vendor/oxide/l1-contracts (pulls @aztec-foundation/l1-artifacts
//      whose sources @oxide/l1-contracts and OxidePortal.sol consume via remappings).
//   2. The pinned Solidity repositories under vendor/oxide/l1-contracts/.deps/.
//   3. `forge build` inside vendor/oxide/l1-contracts/ (writes
//      vendor/oxide/dist/l1_contracts/artifacts/).
//   4. `node gen_abis.mjs` inside vendor/oxide/yarn-project/l1-contracts/
//      (emits src/abis/*.ts from the Foundry JSON).
//   5. The three refund circuits under
//      `vendor/oxide/noir-projects/{frozen_notes_refund,frozen_deposits_refund,unprocessed_deposit_refund}/target/`,
//      which @oxide/refund-proof JSON-imports, extracted from Oxide's pins. A tree without a pin
//      stubs the circuit, and `OXIDE_REFUND_CIRCUITS=required` fails instead.
//   6. tsc-build each yarn-project/ package in topological order.
//
// Steps 1-5 are gated by sentinel files so subsequent runs short-circuit;
// the script is idempotent and a full from-cold run is ~1 min.

import { execFileSync } from "node:child_process"
import {
  existsSync,
  statSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { holdBuildLock } from "./build-lock.mjs"
import { moveChanged } from "./move-changed.mjs"
import { extractOxidePin, hasOxidePin } from "./oxide-pins.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, "../../..")
const VENDOR_ROOT = resolve(REPO_ROOT, "vendor/oxide")
const YARN_PROJECT = resolve(VENDOR_ROOT, "yarn-project")
const L1_CONTRACTS = resolve(VENDOR_ROOT, "l1-contracts")
const L1_DIST = resolve(VENDOR_ROOT, "dist/l1_contracts")

// The ABI .ts files gen_abis.mjs writes — derived from its own TARGETS map so
// the sentinel never under-covers when oxide adds a contract. gen_abis.mjs
// emits one `<sym>.ts` per TARGETS key; its generation loop runs at module
// load, so we parse the keys from its source instead of importing it. The
// completeness check matters because gen_abis.mjs writes one file at a time:
// a partial run (crashed on a missing forge artifact) must not let a later run
// skip ABI generation entirely.
const GEN_ABIS = resolve(YARN_PROJECT, "l1-contracts/scripts/gen_abis.mjs")
const ABI_TARGETS = (() => {
  const src = readFileSync(GEN_ABIS, "utf8")
  const start = src.indexOf("const TARGETS = {")
  const block = src.slice(start, src.indexOf("\n};", start))
  const targets = [...block.matchAll(/(\w+):\s*\{/g)].map((m) => `${m[1]}.ts`)
  if (targets.length === 0) {
    console.error(`ERROR: could not derive ABI targets from ${GEN_ABIS}`)
    process.exit(1)
  }
  return targets
})()
const ABI_DIR = resolve(YARN_PROJECT, "l1-contracts/src/abis")

// Sentinel files that mark each upstream-build step as done.
const SENTINELS = {
  yarnInstall: resolve(L1_CONTRACTS, "node_modules/.yarn-state.yml"),
  l1Forge: resolve(L1_DIST, "artifacts/OxidePortal.sol/OxidePortal.json"),
}

const NOIR_PROJECTS = resolve(VENDOR_ROOT, "noir-projects")
const REFUND_CIRCUITS = [
  "frozen_notes_refund",
  "frozen_deposits_refund",
  "unprocessed_deposit_refund",
]

// Build oxide-lib-tee before oxide-lib, which re-exports its shared protocol types.
// tee-enclave hosts LocalTeeSigner (the sandbox in-process signer) and depends on oxide-lib.
// refund-proof bundles the frozen/unprocessed refund circuits oxide-client re-exports.
// telemetry is the metrics client of the relayer, the resolver and the L1 observer.
const PACKAGES = [
  "oxide-lib-tee",
  "oxide-lib",
  "tee-enclave",
  "l1-contracts",
  "refund-proof",
  "oxide-client",
  "telemetry",
]
// Oxide's bridge e2e harness, which only @obsidion/app-e2e imports. It reads the generated @oxide/noir-contracts.js, so
// only `build:e2e-harness` builds it, after the E2E runtime (sandbox-env's scripts/e2e-world/prepare.sh).
const E2E_HARNESS = ["deploy-lib", "snapshot-service", "end-to-end"]
// Oxide's deployer, whose `run_local_bridges --prebuilt` deploys the bridges of the local sandbox and the E2E world.
// It sits beside yarn-project, builds to dist/, and only `build:deployer` builds it, for sandbox-env.
const DEPLOYER = "deployer"
const packageDir = (pkg) =>
  pkg === DEPLOYER ? resolve(VENDOR_ROOT, pkg) : resolve(YARN_PROJECT, pkg)
const outDir = (pkg) => resolve(packageDir(pkg), pkg === DEPLOYER ? "dist" : "dest")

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

// Runs share the sentinels below, each package's sibling build config and its dest/, and CI's app-deps and e2e-world
// steps run this script side by side. Under `dist/`, which vendor/oxide ignores and the pin-bump invalidation keeps.
await holdBuildLock(resolve(VENDOR_ROOT, "dist/.wallet-build.lock"))

// --- Upstream-build steps (idempotent) -------------------------------------

// The forge/ABI sentinels are existence-based and the tsc step below is mtime-based, so a vendor
// pin bump would otherwise leave stale L1 artifacts (and gen_abis crashing on interfaces the
// stale artifacts lack). Stamp the submodule SHA; on mismatch, invalidate the forge outputs,
// generated ABIs and every package's `dest/` so they rebuild against the new pin.
// A container build has no repo to ask — `.dockerignore` excludes `.git` — and no
// stale artifacts either, since the stage starts clean. So a missing SHA means
// "nothing to invalidate", not a build failure. `OXIDE_VENDOR_SHA` supplies it
// where git is unavailable but the stamp is still wanted.
const VENDOR_SHA_STAMP = resolve(L1_DIST, ".vendor-sha")
const exportManifest = resolve(REPO_ROOT, "EXPORT-MANIFEST.json")
// The public export can omit a package, which it then does not build.
const exportedPackages = existsSync(exportManifest)
  ? JSON.parse(readFileSync(exportManifest, "utf8")).oxidePackages
  : undefined
const BUILT_PACKAGES = [
  ...PACKAGES,
  ...(process.env.OXIDE_E2E_HARNESS === "1" ? E2E_HARNESS : []),
  ...(process.env.OXIDE_DEPLOYER === "1" ? [DEPLOYER] : []),
].filter((pkg) => !exportedPackages || exportedPackages.includes(`@oxide/${pkg}`))
const vendorSha =
  process.env.OXIDE_VENDOR_SHA?.trim() ||
  (existsSync(exportManifest) ? JSON.parse(readFileSync(exportManifest, "utf8")).oxidePin : "") ||
  (() => {
    try {
      return execFileSync("git", ["-C", VENDOR_ROOT, "rev-parse", "HEAD"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim()
    } catch {
      console.error("vendor/oxide is not a git checkout — skipping the pin-bump invalidation")
      return ""
    }
  })()
if (
  vendorSha &&
  (!existsSync(VENDOR_SHA_STAMP) || readFileSync(VENDOR_SHA_STAMP, "utf8").trim() !== vendorSha)
) {
  console.error(`vendor/oxide pin moved (or first build) — clearing forge outputs, ABIs and dest/`)
  // The pin can move the l1-contracts dependencies (e.g. the l1-artifacts that forge remaps to).
  rmSync(SENTINELS.yarnInstall, { force: true })
  rmSync(L1_DIST, { recursive: true, force: true })
  rmSync(resolve(L1_CONTRACTS, ".cache"), { recursive: true, force: true })
  rmSync(ABI_DIR, { recursive: true, force: true })
  // tsc emits into dest/ without pruning it, so a module the old pin had and the new one dropped
  // survives as an orphan importing symbols the regenerated modules no longer export — and the
  // mtime check below sees a dest/ newer than src/ and skips the package entirely. Neither the
  // failure nor the skip is visible here: it surfaces later as a SyntaxError from a consumer.
  for (const pkg of [...PACKAGES, ...E2E_HARNESS, DEPLOYER]) {
    rmSync(outDir(pkg), { recursive: true, force: true })
  }
  for (const circuit of REFUND_CIRCUITS) {
    rmSync(resolve(NOIR_PROJECTS, circuit, "target"), { recursive: true, force: true })
  }
}

if (!existsSync(SENTINELS.yarnInstall)) {
  console.error("vendor/oxide/l1-contracts: yarn install (pulls @aztec-foundation/l1-artifacts)")
  run("yarn", ["install"], L1_CONTRACTS)
}

if (!existsSync(SENTINELS.l1Forge)) {
  run("bash", ["fetch_solidity_deps.sh"], L1_CONTRACTS)
  console.error("vendor/oxide/l1-contracts: forge build --skip test")
  // Skips only *.t.sol; the test/ mocks gen_abis.mjs reads still build.
  run("forge", ["build", "--skip", "test"], L1_CONTRACTS)
}

const allAbisExist = ABI_TARGETS.every((name) => existsSync(resolve(ABI_DIR, name)))
if (!allAbisExist) {
  console.error("vendor/oxide/yarn-project/l1-contracts: gen_abis.mjs")
  run("node", ["scripts/gen_abis.mjs"], resolve(YARN_PROJECT, "l1-contracts"))
}

// Everything pin-derived is now in place — stamp the pin so the next run
// short-circuits (and a future pin bump invalidates again). With no SHA there is
// nothing to compare against later, so writing a stamp would only be misleading.
if (vendorSha) writeFileSync(VENDOR_SHA_STAMP, `${vendorSha}\n`)

// Only a frozen-source refund executes these circuits, so a tree without their pins stubs them.
const refundCircuitsRequired = process.env.OXIDE_REFUND_CIRCUITS === "required"
for (const circuit of REFUND_CIRCUITS) {
  const artifact = resolve(NOIR_PROJECTS, circuit, "target", `${circuit}.json`)
  if (hasOxidePin(circuit)) {
    extractOxidePin(circuit)
  } else if (refundCircuitsRequired) {
    console.error(`ERROR: vendor/oxide/noir-projects/${circuit} has no pinned circuit`)
    process.exit(1)
  } else if (!existsSync(artifact)) {
    console.error(`Stubbing ${artifact}: ${circuit} has no Oxide pin`)
    mkdirSync(dirname(artifact), { recursive: true })
    writeFileSync(artifact, "{}\n")
  }
}

// --- tsc build per package -------------------------------------------------

// Resolve a tsc binary from any sibling workspace that has typescript hoisted.
// We avoid `pnpm exec tsc` because the vendored yarn-project package.json
// pins `packageManager: yarn@*` which makes pnpm bail.
const tscCandidates = [
  resolve(REPO_ROOT, "node_modules/.bin/tsc"),
  resolve(REPO_ROOT, "packages/core/node_modules/.bin/tsc"),
  resolve(REPO_ROOT, "packages/sdk/node_modules/.bin/tsc"),
]
const tsc = tscCandidates.find((p) => existsSync(p))
if (!tsc) {
  console.error("ERROR: no hoisted tsc binary found; run `pnpm install` first.")
  process.exit(1)
}

// Write a sibling tsconfig.wallet-build.json that extends the vendored tsconfig but
// excludes *.test.ts. The vendored packages don't ship @types/jest at the
// pnpm-workspace level (oxide's CI yarn-install does), so test files trip
// "Cannot find name 'describe'". The override is idempotent and lives inside
// the submodule tree (untracked); cleaner than editing the vendored tsconfig.
//
// EXTRA_EXCLUDES drops files that pull in an @oxide package we deliberately
// don't build. oxide-client's token.ts imports the generated @oxide/noir-contracts.js
// bindings, so it drops out, and so does the barrel index.ts: consumers import
// oxide-client's bindings-free subpaths (l2_operations.js, types.js, …), never the barrel.
// The e2e harness imports token.js and builds after @oxide/noir-contracts.js, so it keeps token.ts.
//
// tee-enclave's src/testing/ holds worker entrypoints that only its own *.test.ts
// spawn, by URL, for Node to run under native type stripping — so they import with
// explicit .ts extensions, which tsc rejects unless allowImportingTsExtensions is on
// (and that in turn forbids emit). Excluding the whole directory keeps them out of a
// build that emits, and covers any worker oxide adds later.
const EXTRA_EXCLUDES = {
  "oxide-client": [
    ...(process.env.OXIDE_E2E_HARNESS === "1" ? [] : ["src/token.ts"]),
    "src/index.ts",
  ],
  "tee-enclave": ["src/testing/**"],
  [DEPLOYER]: ["src/test/**"],
}

function writeBuildConfig(buildConfig, pkg) {
  const config =
    JSON.stringify(
      {
        extends: "./tsconfig.json",
        exclude: ["**/*.test.ts", ...(EXTRA_EXCLUDES[pkg] ?? [])],
      },
      null,
      2,
    ) + "\n"
  if (!existsSync(buildConfig) || readFileSync(buildConfig, "utf8") !== config) {
    writeFileSync(buildConfig, config)
  }
  return config
}

// The config a dest/ was built under, kept inside it so that a cache restores the two together.
// A dest/ built under other excludes is stale however new it is.
const BUILD_STAMP = ".wallet-build.json"

for (const pkg of BUILT_PACKAGES) {
  const dir = packageDir(pkg)
  const dest = outDir(pkg)
  const src = resolve(dir, "src")
  const buildConfig = resolve(dir, "tsconfig.wallet-build.json")
  const config = writeBuildConfig(buildConfig, pkg)
  const stamp = resolve(dest, BUILD_STAMP)
  const sameConfig = existsSync(stamp) && readFileSync(stamp, "utf8") === config
  if (sameConfig && newestMtime(src) <= newestMtime(dest)) {
    continue
  }
  console.error(`Building @oxide/${pkg} ${outDir(pkg).slice(dir.length + 1)}/ ...`)
  // tsc emits beside dest/, at its depth so the source maps' paths match, and only what changed
  // moves in: sandbox-env's deploy and `build:e2e-harness` run this beside tests that read dest/.
  const emitted = mkdtempSync(`${dest}.`)
  try {
    execFileSync(tsc, ["-p", buildConfig, "--outDir", emitted], { stdio: "inherit" })
    moveChanged(emitted, dest)
    // Last, so a failed build leaves dest/ stale, and one that moved nothing leaves it newer
    // than src/.
    writeFileSync(stamp, config)
  } finally {
    rmSync(emitted, { recursive: true, force: true })
  }
}
