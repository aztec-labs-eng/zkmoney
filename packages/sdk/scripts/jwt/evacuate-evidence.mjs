#!/usr/bin/env node
/**
 * Copy the experiment's evidence out of the disposable worktree.
 *
 * The branch is never merged, and the compiled artifacts it depends on are gitignored
 * (`packages/contracts/circuits/**​/target/*.json`, `packages/contracts/src/artifacts/target/`),
 * so everything cited by the write-up dies with the tree unless it is copied. `docs/reviews/`
 * resolves outside the git worktree, which is why it is the destination.
 *
 * Emits MANIFEST.sha256 so a reader months from now can check that what they are looking at is
 * what was actually measured.
 */

import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "fs"
import { join, resolve, dirname, relative } from "path"
import { fileURLToPath } from "url"
import { createHash } from "crypto"

const __dirname = dirname(fileURLToPath(import.meta.url))
const SDK_ROOT = resolve(__dirname, "../..")
const REPO = resolve(SDK_ROOT, "../..")
const RECORDS = join(SDK_ROOT, "test/fixtures/toolchain/records")
const TOOLCHAIN = join(SDK_ROOT, "test/fixtures/toolchain")
const DEST = resolve(REPO, "docs/reviews/2026-08-22-toolchain-compat-evidence")

/** Sources as run — without these the records are unauditable. */
const HARNESS = [
  "packages/sdk/scripts/jwt/generate-zkjwt-proof-at-pin.mjs",
  "packages/sdk/scripts/jwt/compare-pins.mjs",
  "packages/sdk/scripts/jwt/make-corrupted-proofs.mjs",
  "packages/sdk/scripts/jwt/make-cell-f-fixture.mjs",
  "packages/sdk/scripts/jwt/cross-pin-verify.mjs",
  "packages/sdk/scripts/jwt/probe-class-ids.mjs",
  "packages/sdk/scripts/jwt/evacuate-evidence.mjs",
  "packages/sdk/test/utils/toolchainFixtures.ts",
  "packages/sdk/test/utils/toolchainRecords.ts",
  "packages/sdk/test/toolchain/staleBytecodeProbe.test.ts",
  "packages/sdk/test/paylink/email/cross-pin-claim.test.ts",
]

/** Probe sources + manifests, so "identical but for the pin" is checkable rather than asserted. */
const PROBES = ["probe-beta22", "probe-beta25"]

function walk(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry)
    if (statSync(p).isDirectory()) walk(p, base, out)
    else out.push(relative(base, p))
  }
  return out
}

function copyInto(srcRoot, relPath, destSub) {
  const src = join(srcRoot, relPath)
  const dest = join(DEST, destSub, relPath)
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(src, dest)
  return join(destSub, relPath)
}

mkdirSync(DEST, { recursive: true })
const copied = []

// 1. Every record, fixture, ACIR+ABI, proof, vk and the shared logical input.
for (const rel of walk(RECORDS)) copied.push(copyInto(RECORDS, rel, "records"))

// 2. Probe artifacts AND their sources/manifests.
for (const probe of PROBES) {
  for (const rel of walk(join(TOOLCHAIN, probe))) {
    copied.push(copyInto(join(TOOLCHAIN, probe), rel, join("probes", probe)))
  }
}

// 3. The exact deployed paylink_email artifact cells C and F claimed against — gitignored, so
//    without this someone could later argue the cells ran against stale bytecode.
const paylinkArtifact = join(
  REPO,
  "packages/contracts/src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
)
try {
  mkdirSync(join(DEST, "contract"), { recursive: true })
  copyFileSync(paylinkArtifact, join(DEST, "contract/paylink_email-PaylinkEmail.json"))
  copied.push("contract/paylink_email-PaylinkEmail.json")
} catch (e) {
  console.warn(`WARNING: could not archive paylink_email artifact: ${e.message}`)
}

// 4. The harness as run.
for (const rel of HARNESS) {
  try {
    copied.push(copyInto(REPO, rel, "harness"))
  } catch (e) {
    console.warn(`WARNING: missing harness file ${rel}: ${e.message}`)
  }
}

const manifest = copied
  .sort()
  .map((rel) => `${createHash("sha256").update(readFileSync(join(DEST, rel))).digest("hex")}  ${rel}`)
  .join("\n")
writeFileSync(join(DEST, "MANIFEST.sha256"), manifest + "\n")

console.log(`evacuated ${copied.length} files → ${DEST}`)
console.log(`manifest: ${join(DEST, "MANIFEST.sha256")}`)
