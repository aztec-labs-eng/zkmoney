#!/usr/bin/env node
// Build glue for the vendored `@aztec-relay/*` packages. They export only `dest/`, and their yarn `packageManager`
// keeps `pnpm --filter` from running their build scripts, so this compiles each with the hoisted tsc.
//
//   1. `forge build` in vendor/aztec-relay/l1-contracts, into vendor/aztec-relay/dist/l1_contracts/artifacts. Its
//      remappings point at vendor/oxide's sources and at the l1-artifacts of vendor/oxide's install, so the build
//      needs neither aztec-relay's own install nor its nested Oxide submodule. aztec-relay compiles with no metadata
//      hash, so the paths do not change the bytecode.
//   2. `gen_abis.mjs` of @aztec-relay/l1-contracts.
//   3. tsc of l1-contracts, relay-lib and oxide.
//   4. With AZTEC_RELAY_RELAYER=1, the RelayLedger bindings of @aztec-relay/noir-contracts.js, generated from the
//      wallet's pinned RelayLedger artifact, and the relayer. The local sandbox and @obsidion/app-e2e run them, and
//      the relayer image holds them (iac/modules/oxide-periphery/relayer/release/build_image.sh).
//
// @obsidion/oxide-build runs first: it installs vendor/oxide/l1-contracts and builds the `@oxide/*` packages that
// @aztec-relay/oxide compiles against.

import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { moveChanged } from "../../oxide-build/scripts/move-changed.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, "../../..")
const VENDOR_ROOT = resolve(REPO_ROOT, "vendor/aztec-relay")
const YARN_PROJECT = resolve(VENDOR_ROOT, "yarn-project")
const L1_CONTRACTS = resolve(VENDOR_ROOT, "l1-contracts")
const L1_DIST = resolve(VENDOR_ROOT, "dist/l1_contracts")
const OXIDE_L1 = resolve(REPO_ROOT, "vendor/oxide/l1-contracts")
const L1_ARTIFACTS = resolve(OXIDE_L1, "node_modules/@aztec-foundation/l1-artifacts/l1-contracts")
const ABI_DIR = resolve(YARN_PROJECT, "l1-contracts/src/abis")
const LEDGER_ARTIFACT = "relay_ledger_contract-RelayLedger.json"
const PINNED_LEDGER = resolve(
  REPO_ROOT,
  "packages/contracts/src/artifacts/target/relay_ledger_contract",
  LEDGER_ARTIFACT,
)

const withRelayer = process.env.AZTEC_RELAY_RELAYER === "1"
// tsc order: oxide reads l1-contracts and relay-lib, the relayer reads all of them.
const PACKAGES = ["l1-contracts", "relay-lib", "oxide"]
const RELAYER_PACKAGES = ["noir-contracts.js", "relayer"]

function fail(message) {
  console.error(`ERROR: ${message}`)
  process.exit(1)
}

function run(cmd, args, cwd, env = {}) {
  console.error(`> ${cmd} ${args.join(" ")}   (cwd: ${cwd})`)
  execFileSync(cmd, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } })
}

function newestMtime(dir) {
  let newest = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = resolve(dir, entry.name)
    const m = entry.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs
    if (m > newest) newest = m
  }
  return newest
}

if (!existsSync(resolve(L1_CONTRACTS, "foundry.toml"))) {
  fail(
    "vendor/aztec-relay is not checked out; run `git submodule update --init vendor/aztec-relay`",
  )
}
if (!existsSync(resolve(L1_ARTIFACTS, "src"))) {
  fail("vendor/oxide/l1-contracts is not installed; build @obsidion/oxide-build first")
}

// A pin bump leaves forge outputs, ABIs and dest/ of the old pin behind, and the mtime check below would keep
// them. The stamp holds the pin they were built from. A container build has no git, and starts clean.
const VENDOR_SHA_STAMP = resolve(L1_DIST, ".vendor-sha")
const vendorSha =
  process.env.AZTEC_RELAY_VENDOR_SHA?.trim() ||
  (() => {
    try {
      return execFileSync("git", ["-C", VENDOR_ROOT, "rev-parse", "HEAD"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim()
    } catch {
      console.error("vendor/aztec-relay is not a git checkout: skipping the pin-bump invalidation")
      return ""
    }
  })()
if (
  vendorSha &&
  (!existsSync(VENDOR_SHA_STAMP) || readFileSync(VENDOR_SHA_STAMP, "utf8").trim() !== vendorSha)
) {
  console.error(
    "vendor/aztec-relay pin moved (or first build): clearing forge outputs, ABIs and dest/",
  )
  rmSync(L1_DIST, { recursive: true, force: true })
  rmSync(resolve(L1_CONTRACTS, ".cache"), { recursive: true, force: true })
  rmSync(ABI_DIR, { recursive: true, force: true })
  for (const pkg of [...PACKAGES, ...RELAYER_PACKAGES]) {
    rmSync(resolve(YARN_PROJECT, pkg, "dest"), { recursive: true, force: true })
  }
}

if (!existsSync(resolve(L1_DIST, "artifacts/RelayVault.sol/RelayVault.json"))) {
  // The first remapping keeps Oxide's own `@core/` imports inside Oxide: aztec-relay maps `@core/` to its own sources.
  const remappings = [
    `${OXIDE_L1}/:@core/=${OXIDE_L1}/src/core/`,
    `@oxide-l1/=${OXIDE_L1}/src/`,
    `@aztec/=${L1_ARTIFACTS}/src/`,
    `@aztec-blob-lib/=${L1_ARTIFACTS}/src/mock/libraries/`,
    `@oz/=${L1_ARTIFACTS}/lib/openzeppelin-contracts/contracts/`,
    `forge-std/=${L1_ARTIFACTS}/lib/forge-std/src/`,
  ]
  run(
    "forge",
    ["build", "--skip", "test", ...remappings.flatMap((remapping) => ["--remappings", remapping])],
    L1_CONTRACTS,
    { FOUNDRY_ALLOW_PATHS: JSON.stringify([OXIDE_L1, L1_ARTIFACTS]) },
  )
}

// gen_abis.mjs writes one file per contract and an index last, so a run that failed halfway leaves no index.
if (!existsSync(resolve(ABI_DIR, "index.ts"))) {
  run("node", ["scripts/gen_abis.mjs"], resolve(YARN_PROJECT, "l1-contracts"))
}

if (vendorSha) writeFileSync(VENDOR_SHA_STAMP, `${vendorSha}\n`)

const tsc = [
  resolve(REPO_ROOT, "node_modules/.bin/tsc"),
  resolve(REPO_ROOT, "packages/core/node_modules/.bin/tsc"),
  resolve(REPO_ROOT, "packages/sdk/node_modules/.bin/tsc"),
].find((p) => existsSync(p))
if (!tsc) fail("no hoisted tsc binary found; run `pnpm install` first")

// The RelayLedger bindings. aztec-relay's generate-types.sh reads the compiled artifact from noir-projects and the
// builder from yarn-project/node_modules, so the pinned artifact and the pnpm store's builder are put there.
function generateLedgerBindings() {
  if (!existsSync(PINNED_LEDGER)) {
    fail(`${PINNED_LEDGER} is missing; run \`pnpm build:contracts\` first`)
  }
  const pkg = resolve(YARN_PROJECT, "noir-contracts.js")
  const generated = resolve(pkg, "artifacts", LEDGER_ARTIFACT)
  if (
    existsSync(generated) &&
    existsSync(resolve(pkg, "src/index.ts")) &&
    readFileSync(generated).equals(readFileSync(PINNED_LEDGER))
  ) {
    return
  }
  const target = resolve(VENDOR_ROOT, "noir-projects/relay_ledger_contract/target")
  mkdirSync(target, { recursive: true })
  copyFileSync(PINNED_LEDGER, resolve(target, LEDGER_ARTIFACT))
  const builder = resolveBuilder()
  const link = resolve(YARN_PROJECT, "node_modules/@aztec-labs/builder")
  mkdirSync(dirname(link), { recursive: true })
  rmSync(link, { recursive: true, force: true })
  symlinkSync(builder, link)
  rmSync(resolve(pkg, "dest"), { recursive: true, force: true })
  run("bash", ["scripts/generate-types.sh"], pkg)
}

// Nothing in the workspace imports the builder, so it is found in the pnpm store, at the wallet's Aztec version.
function resolveBuilder() {
  const version = readFileSync(resolve(REPO_ROOT, "package.json"), "utf8").match(
    /--newVersion v?([0-9a-zA-Z.-]+)/,
  )[1]
  const store = resolve(REPO_ROOT, "node_modules/.pnpm")
  const entry = readdirSync(store).find(
    (name) =>
      name === `@aztec-labs+builder@${version}` ||
      name.startsWith(`@aztec-labs+builder@${version}_`),
  )
  if (!entry) fail(`@aztec-labs/builder@${version} is not in the pnpm store; run \`pnpm install\``)
  return resolve(store, entry, "node_modules/@aztec-labs/builder")
}

if (withRelayer) generateLedgerBindings()

// The config a dest/ was built under, kept inside it. A dest/ built under another config is stale however new it is.
const BUILD_STAMP = ".wallet-build.json"

for (const pkg of [...PACKAGES, ...(withRelayer ? RELAYER_PACKAGES : [])]) {
  const dir = resolve(YARN_PROJECT, pkg)
  const dest = resolve(dir, "dest")
  // The packages keep no @types/jest at the pnpm workspace level, so their tests stay out of the build.
  const buildConfig = resolve(dir, "tsconfig.wallet-build.json")
  const config =
    JSON.stringify({ extends: "./tsconfig.json", exclude: ["**/*.test.ts"] }, null, 2) + "\n"
  if (!existsSync(buildConfig) || readFileSync(buildConfig, "utf8") !== config) {
    writeFileSync(buildConfig, config)
  }
  const stamp = resolve(dest, BUILD_STAMP)
  const sameConfig = existsSync(stamp) && readFileSync(stamp, "utf8") === config
  if (sameConfig && newestMtime(resolve(dir, "src")) <= newestMtime(dest)) continue
  console.error(`Building @aztec-relay/${pkg} dest/ ...`)
  // tsc emits beside dest/ and only what changed moves in, so a test that reads dest/ meanwhile sees whole files.
  const emitted = mkdtempSync(`${dest}.`)
  try {
    execFileSync(tsc, ["-p", buildConfig, "--outDir", emitted], { stdio: "inherit" })
    moveChanged(emitted, dest)
    writeFileSync(stamp, config)
  } finally {
    rmSync(emitted, { recursive: true, force: true })
  }
}
