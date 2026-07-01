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
//   1. `yarn install` inside vendor/oxide/l1-contracts (pulls @aztec/l1-artifacts
//      whose sources @oxide/l1-contracts and TEEPortal.sol consume via remappings).
//   2. `forge build` inside vendor/oxide/l1-contracts/lib/nitro-validator/
//      (produces CertManager.json + NitroValidator.json that gen_abis.mjs reads).
//   3. `forge build` inside vendor/oxide/l1-contracts/ (TEEPortal artifacts).
//   4. `node gen_abis.mjs` inside vendor/oxide/yarn-project/l1-contracts/
//      (emits src/abis/*.ts from the Foundry JSON).
//   5. Stub both escape-door artifacts under
//      `vendor/oxide/noir-projects/{frozen_notes,frozen_message}_escape_door/target/`
//      — needed only because oxide-client's index re-exports modules that
//      JSON-import these. The frozen-archive path isn't exercised here;
//      runtime values are unused.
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

// All ABI .ts files gen_abis.mjs writes. The sentinel for the abi step
// checks every file exists, not just TEEPortal.ts — gen_abis.mjs writes one
// at a time and a partial run (e.g. crashed on a missing forge artifact)
// would otherwise let a subsequent run skip ABI generation entirely.
const ABI_TARGETS = [
  "TEEPortal.ts",
  "MockCertManager.ts",
  "MockNitroValidator.ts",
  "MockPredicate.ts",
  "OxideTestERC20.ts",
  "TestCertManager.ts",
  "FrozenNotesEscapeDoorVerifier.ts",
  "FrozenMessageEscapeDoorVerifier.ts",
  "CertManager.ts",
  "NitroValidator.ts",
]
const ABI_DIR = resolve(YARN_PROJECT, "l1-contracts/src/abis")

// Sentinel files that mark each upstream-build step as done.
const SENTINELS = {
  yarnInstall: resolve(L1_CONTRACTS, "node_modules/.yarn-state.yml"),
  nitroForge: resolve(NITRO, "out/CertManager.sol/CertManager.json"),
  l1Forge: resolve(L1_CONTRACTS, "out/TEEPortal.sol/TEEPortal.json"),
  frozenNotesArtifact: resolve(
    VENDOR_ROOT,
    "noir-projects/frozen_notes_refund/target/frozen_notes_refund.json",
  ),
  frozenMessageArtifact: resolve(
    VENDOR_ROOT,
    "noir-projects/frozen_deposit_refund/target/frozen_deposit_refund.json",
  ),
  unprocessedDepositArtifact: resolve(
    VENDOR_ROOT,
    "noir-projects/unprocessed_deposit_refund/target/unprocessed_deposit_refund.json",
  ),
}

// Topological order: leaves first. oxide-lib has no @oxide/* deps and now hosts
// the TEE attestation subtree (formerly the standalone tee-attestation package);
// everything else depends on it. tee-enclave hosts LocalTeeSigner. end-to-end-oxide
// carries the `generateTestAttestation` fixture consumed by registerTeeSigner + deploy.
const PACKAGES = [
  "oxide-lib",
  "tee-enclave",
  "l1-contracts",
  "refund-proof",
  "oxide-client",
  "end-to-end-oxide",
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
  console.error("vendor/oxide/l1-contracts: forge build (production + fixtures)")
  // gen_abis consumes production artifacts plus a few test fixtures (MockCertManager,
  // MockNitroValidator, TestCertManager, OxideTestERC20). Skip oxide's own `.t.sol`
  // suites and the MockOutbox fixture — they exercise the withdrawal protocol and
  // haven't been re-migrated to the 20260701 outbox interface, and gen_abis doesn't
  // need them.
  run("forge", ["build", "--skip", ".t.sol", "--skip", "MockOutbox", "--skip", "script/**"], L1_CONTRACTS)
  // The concrete cert manager / nitro validator forks and the test ERC20 live under
  // the shared-l1 lib and are only reachable from the skipped `.t.sol` suites, so the
  // production build won't emit them. gen_abis needs CertManager + NitroValidator, and
  // the obsidion web-faucet needs OxideTestERC20 — compile all three explicitly.
  run(
    "forge",
    [
      "build",
      "lib/oxide-infra/shared-l1/src/oxide/lib/CertManager.sol",
      "lib/oxide-infra/shared-l1/src/oxide/lib/NitroValidator.sol",
      "lib/oxide-infra/shared-l1/src/oxide/mocks/OxideTestERC20.sol",
    ],
    L1_CONTRACTS,
  )
}

const allAbisExist = ABI_TARGETS.every((name) => existsSync(resolve(ABI_DIR, name)))
if (!allAbisExist) {
  console.error("vendor/oxide/yarn-project/l1-contracts: gen_abis.mjs")
  run("node", ["scripts/gen_abis.mjs"], resolve(YARN_PROJECT, "l1-contracts"))
}

// Stub the two escape-door artifacts that @oxide/escape-door-proof
// JSON-imports. Renamed from `asserted_token_escape_door.json` after
// the vendor bump to f3dab94 split the circuit into frozen_notes and
// frozen_message variants. Runtime values are unused here — the
// frozen-archive path isn't exercised by the wallet.
for (const stub of [
  SENTINELS.frozenNotesArtifact,
  SENTINELS.frozenMessageArtifact,
  SENTINELS.unprocessedDepositArtifact,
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
