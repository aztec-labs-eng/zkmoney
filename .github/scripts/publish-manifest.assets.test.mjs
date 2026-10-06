// Run: node --test .github/scripts/publish-manifest.assets.test.mjs

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const SCRIPT = join(REPO_ROOT, ".github/scripts/publish-manifest.sh")
const read = (path) => readFileSync(join(REPO_ROOT, path), "utf8")
const target = (name) => JSON.parse(read(`targets/${name}.json`))

const SHA = "a".repeat(40)
const SLOT = /^export const CONTRACT_SERVICE_VERSION = "(.*)"$/m.exec(
  read("packages/core/src/constants/index.ts"),
)[1]
const DAI_PORTAL = "0x12E9Bf217CF5566Bb82253C54400798205E1bE62"
const DAI_CUT = "d".repeat(40)
const SKY_PORTAL = target("staging").assets[0].portal
const SKY_CUT = "5".repeat(40)
const READ_AT = "2026-10-06T00:00:00Z"
// The manifest spells the portal in its own case; the profile takes that spelling.
const SKY_IN_MANIFEST = SKY_PORTAL.toUpperCase().replace(/^0X/, "0x")

function compose(targetName, deployments) {
  const dir = mkdtempSync(join(tmpdir(), "publish-assets-"))
  const bin = join(dir, "bin")
  mkdirSync(bin)
  // No config-service bucket: the version composes locally, with no store reads.
  writeFileSync(join(bin, "read-ssm-facts.sh"), "#!/usr/bin/env bash\necho NONE\necho NONE\n")
  chmodSync(join(bin, "read-ssm-facts.sh"), 0o755)
  const manifestUrl = `file://${join(dir, "manifest.v4.json")}`
  writeFileSync(join(dir, "manifest.v4.json"), JSON.stringify({ deployments }))
  const slicePath = join(dir, "contracts.json")
  writeFileSync(
    slicePath,
    JSON.stringify({
      network: target(targetName).network,
      slot: SLOT,
      gitSha: SHA,
      oxide: {
        manifestUrl,
        portal: DAI_PORTAL,
        timestamp: READ_AT,
        gitSha: DAI_CUT,
      },
      contracts: {
        claimFpc: {
          address: "0x" + "1".repeat(64),
          classId: "0x" + "2".repeat(64),
          meta: { configHash: "0x01", policyManifest: { v: 1 } },
        },
      },
      vkeys: { zkJwtVkeyHash: "0x" + "3".repeat(64) },
    }),
  )
  const out = join(dir, "out")
  const run = spawnSync("bash", [SCRIPT, "contracts", targetName, SHA], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      READ_SSM_FACTS_BIN: join(bin, "read-ssm-facts.sh"),
      MANIFEST_AZTEC_VERSION: "v5",
      MANIFEST_SLICE_PATH: slicePath,
      MANIFEST_DIR: out,
      OXIDE_MANIFEST_URL: manifestUrl,
      OXIDE_PORTAL: DAI_PORTAL,
    },
  })
  const file = join(out, `${targetName}-v5.json`)
  const version = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8")).versions["0.1.0"]
    : undefined
  return { run, version }
}

const DAI_ENTRY = { label: "v12", portal: DAI_PORTAL, gitSha: DAI_CUT, updatedAt: READ_AT }

test("lists DAI at the pinned deployment, then the target's assets at their manifest cuts", () => {
  const { run, version } = compose("staging", [
    DAI_ENTRY,
    { label: "v12-sky", portal: SKY_IN_MANIFEST, gitSha: SKY_CUT },
  ])
  assert.equal(run.status, 0, run.stderr)
  assert.equal(version.oxide.expectedGitSha, DAI_CUT)
  assert.deepEqual(version.assets, [
    { symbol: "DAI", portal: DAI_PORTAL, expectedGitSha: DAI_CUT },
    {
      symbol: "sUSDS",
      portal: SKY_IN_MANIFEST,
      expectedGitSha: SKY_CUT,
    },
  ])
})

test("lists DAI alone for a target with no other assets", () => {
  assert.equal(target("prod").assets, undefined)
  const { run, version } = compose("prod", [DAI_ENTRY])
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(version.assets, [{ symbol: "DAI", portal: DAI_PORTAL, expectedGitSha: DAI_CUT }])
})

test("refuses a target asset the oxide manifest does not deploy", () => {
  const { run, version } = compose("staging", [DAI_ENTRY])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /no manifest entry for sUSDS/)
  assert.equal(version, undefined)
})

test("refuses a target asset whose manifest entry names no commit", () => {
  for (const gitSha of [undefined, "0".repeat(40), "local-build"]) {
    const { run, version } = compose("staging", [
      DAI_ENTRY,
      { label: "v12-sky", portal: SKY_PORTAL, gitSha },
    ])
    assert.equal(run.status, 1, String(gitSha))
    assert.match(run.stderr, /names no commit to pin/)
    assert.equal(version, undefined)
  }
})

test("refuses a manifest that republished the DAI entry since the contracts deploy read it", () => {
  const { run, version } = compose("staging", [
    { ...DAI_ENTRY, updatedAt: "2026-10-06T01:00:00Z" },
    { label: "v12-sky", portal: SKY_PORTAL, gitSha: SKY_CUT },
  ])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /republished .* since the contracts deploy read it/)
  assert.equal(version, undefined)
})
