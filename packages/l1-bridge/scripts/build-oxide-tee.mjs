#!/usr/bin/env node
// Build glue: @obsidion/l1-bridge, @obsidion/sdk, and @obsidion/bridge-relayer
// import from `@oxide/*` vendored packages via their `"./*": "./dest/*"`
// exports maps, so each package's dest/ must exist before tsc / vitest run.
//
// The vendored yarn-project packages have a yarn `packageManager`
// declaration that prevents `pnpm --filter` from running their build scripts.
// We compile each directly with the locally-hoisted tsc instead.
//
// Builds the full subset needed by oxide-client::submit():
//   1. Initialize the nested oxide submodules needed by Foundry.
//   2. `yarn install` inside vendor/oxide/l1-contracts (pulls @aztec/l1-artifacts
//      whose sources @oxide/l1-contracts and TEEPortal.sol consume via remappings).
//   3. `forge build` inside vendor/oxide/l1-contracts/lib/nitro-validator/
//      (produces CertManager.json + NitroValidator.json that gen_abis.mjs reads).
//   4. `forge build` inside vendor/oxide/l1-contracts/ (TEEPortal artifacts).
//   5. `node gen_abis.mjs` inside vendor/oxide/yarn-project/l1-contracts/
//      (emits src/abis/*.ts from the Foundry JSON).
//   6. Stub the escape-door artifacts under
//      `vendor/oxide/noir-projects/{frozen_notes,frozen_message,unprocessed_message}_escape_door/target/`
//      — needed only because oxide-client's index re-exports modules that
//      JSON-import these. The frozen-archive path isn't exercised here;
//      runtime values are unused.
//   7. tsc-build each yarn-project/ package in topological order.
//
// Steps 1-6 are gated by sentinel files so subsequent runs short-circuit;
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
const L1_CONTRACTS_PACKAGE = resolve(YARN_PROJECT, "l1-contracts")

// Sentinel files that mark each upstream-build step as done.
const SENTINELS = {
  yarnInstall: resolve(L1_CONTRACTS, "node_modules/.yarn-state.yml"),
  nitroForge: resolve(NITRO, "out/CertManager.sol/CertManager.json"),
  l1Forge: resolve(L1_CONTRACTS, "out/TEEPortal.sol/TEEPortal.json"),
  frozenNotesArtifact: resolve(
    VENDOR_ROOT,
    "noir-projects/frozen_notes_escape_door/target/frozen_notes_escape_door.json",
  ),
  frozenMessageArtifact: resolve(
    VENDOR_ROOT,
    "noir-projects/frozen_message_escape_door/target/frozen_message_escape_door.json",
  ),
  unprocessedMessageArtifact: resolve(
    VENDOR_ROOT,
    "noir-projects/unprocessed_message_escape_door/target/unprocessed_message_escape_door.json",
  ),
}

const REQUIRED_SUBMODULES = [
  {
    path: "l1-contracts/lib/nitro-validator",
    sentinel: resolve(NITRO, "src/NitroValidator.sol"),
  },
  {
    path: "l1-contracts/lib/oxide-infra",
    sentinel: resolve(L1_CONTRACTS, "lib/oxide-infra/shared-l1/src/oxide/mocks/OxideTestERC20.sol"),
  },
]

const L1_FORGE_SOURCES = [
  resolve(L1_CONTRACTS, "src"),
  resolve(L1_CONTRACTS, "script"),
  resolve(L1_CONTRACTS, "foundry.toml"),
  resolve(L1_CONTRACTS, "remappings.txt"),
]

const NITRO_FORGE_SOURCES = [
  resolve(NITRO, "src"),
  resolve(NITRO, "foundry.toml"),
  resolve(NITRO, "remappings.txt"),
]

const ABI_GENERATOR = resolve(L1_CONTRACTS_PACKAGE, "scripts/gen_abis.mjs")
const ABI_TARGETS = [
  ["TEEPortal", "TEEPortal.sol/TEEPortal.json"],
  ["MockCertManager", "MockCertManager.sol/MockCertManager.json"],
  ["MockNitroValidator", "MockNitroValidator.sol/MockNitroValidator.json"],
  ["MockPredicate", "MockPredicate.sol/MockPredicate.json"],
  ["OxideTestERC20", "OxideTestERC20.sol/OxideTestERC20.json"],
  ["TestCertManager", "TestCertManager.sol/TestCertManager.json"],
  ["FrozenNotesEscapeDoorVerifier", "FrozenNotesEscapeDoorVerifier.sol/HonkVerifier.json"],
  ["FrozenMessageEscapeDoorVerifier", "FrozenMessageEscapeDoorVerifier.sol/HonkVerifier.json"],
  [
    "UnprocessedMessageEscapeDoorVerifier",
    "UnprocessedMessageEscapeDoorVerifier.sol/HonkVerifier.json",
  ],
  ["CertManager", "CertManager.sol/CertManager.json"],
  ["NitroValidator", "NitroValidator.sol/NitroValidator.json"],
]

// Topological order: leaves first. oxide-lib has no @oxide/* deps; everything
// else depends on it. tee-enclave hosts LocalTeeSigner (replaces the deleted
// @oxide/tee/signer.js) and depends on oxide-lib + tee-attestation.
const PACKAGES = [
  "tee-attestation",
  "oxide-lib",
  "tee-enclave",
  "l1-contracts",
  "escape-door-proof",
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

function pathMtime(path) {
  if (!existsSync(path)) {
    return 0
  }
  const stat = statSync(path)
  return stat.isDirectory() ? newestMtime(path) : stat.mtimeMs
}

function isMissingOrOlderThan(target, sources) {
  if (!existsSync(target)) {
    return true
  }
  const targetMtime = statSync(target).mtimeMs
  return sources.some((source) => pathMtime(source) > targetMtime)
}

function abisAreMissingOrStale() {
  return ABI_TARGETS.some(([name, artifactRel]) =>
    isMissingOrOlderThan(resolve(L1_CONTRACTS_PACKAGE, `src/abis/${name}.ts`), [
      resolve(L1_CONTRACTS, "out", artifactRel),
      ABI_GENERATOR,
    ]),
  )
}

function run(cmd, args, cwd) {
  console.error(`> ${cmd} ${args.join(" ")}   (cwd: ${cwd})`)
  execFileSync(cmd, args, { cwd, stdio: "inherit" })
}

// --- Upstream-build steps (idempotent) -------------------------------------

for (const submodule of REQUIRED_SUBMODULES) {
  if (!existsSync(submodule.sentinel)) {
    console.error(`vendor/oxide: initializing ${submodule.path}`)
    run("git", ["submodule", "update", "--init", "--recursive", submodule.path], VENDOR_ROOT)
  }
}

if (!existsSync(SENTINELS.yarnInstall)) {
  console.error("vendor/oxide/l1-contracts: yarn install (pulls @aztec/l1-artifacts)")
  run("yarn", ["install"], L1_CONTRACTS)
}

if (isMissingOrOlderThan(SENTINELS.nitroForge, NITRO_FORGE_SOURCES)) {
  console.error("vendor/oxide/l1-contracts/lib/nitro-validator: forge build")
  run("forge", ["build"], NITRO)
}

if (isMissingOrOlderThan(SENTINELS.l1Forge, L1_FORGE_SOURCES)) {
  console.error("vendor/oxide/l1-contracts: forge build")
  run("forge", ["build"], L1_CONTRACTS)
}

if (abisAreMissingOrStale()) {
  console.error("vendor/oxide/yarn-project/l1-contracts: gen_abis.mjs")
  run("node", ["scripts/gen_abis.mjs"], L1_CONTRACTS_PACKAGE)
}

// Stub the escape-door artifacts that @oxide/escape-door-proof
// JSON-imports. Renamed from `asserted_token_escape_door.json` after
// vendor bumps split the circuit into frozen_notes, frozen_message, and
// unprocessed_message variants. Runtime values are unused here — the
// frozen-archive paths aren't exercised by the wallet.
for (const stub of [
  SENTINELS.frozenNotesArtifact,
  SENTINELS.frozenMessageArtifact,
  SENTINELS.unprocessedMessageArtifact,
]) {
  if (!existsSync(stub)) {
    console.error(`Stubbing ${stub} (frozen-archive path; unused here)`)
    mkdirSync(dirname(stub), { recursive: true })
    writeFileSync(stub, "{}\n")
  }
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

// Write a sibling tsconfig.build.json that extends the vendored tsconfig but
// excludes *.test.ts. The vendored packages don't ship @types/jest at the
// pnpm-workspace level (oxide's CI yarn-install does), so test files trip
// "Cannot find name 'describe'". The override is idempotent and lives inside
// the submodule tree (untracked); cleaner than editing the vendored tsconfig.
function writeBuildConfig(pkgDir) {
  const overridePath = resolve(pkgDir, "tsconfig.build.json")
  writeFileSync(
    overridePath,
    JSON.stringify(
      {
        extends: "./tsconfig.json",
        exclude: ["**/*.test.ts"],
      },
      null,
      2,
    ) + "\n",
  )
  return overridePath
}

for (const pkg of PACKAGES) {
  const dir = resolve(YARN_PROJECT, pkg)
  const dest = resolve(dir, "dest")
  const src = resolve(dir, "src")
  if (existsSync(dest) && newestMtime(src) <= newestMtime(dest)) {
    continue
  }
  console.error(`Building @oxide/${pkg} dest/ ...`)
  const buildConfig = writeBuildConfig(dir)
  execFileSync(tsc, ["-p", buildConfig], { stdio: "inherit" })
}
