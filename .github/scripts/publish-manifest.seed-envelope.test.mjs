// Run: node --test .github/scripts/publish-manifest.seed-envelope.test.mjs

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const SCRIPT = join(REPO_ROOT, ".github/scripts/publish-manifest.sh")

const V1_PORTAL = "0x92308cE04e2416f20b03e941a14F9238C3603334"
const V2_PORTAL = "0x1111111111111111111111111111111111111111"
const CLAIM_FPC = "0x245973e79fc16fa42353cc5a1d4f29ea3536d0240051e7bd69fe38b706c68e1a"

const PINNED_AT = "2026-09-01T20:52:40.152Z"

const entry = (stack, claimFpc = { address: CLAIM_FPC, meta: { policyManifest: { v: 1 } } }) => ({
  oxide: { stack, expectedEntryTimestamp: PINNED_AT },
  contracts: { claimFpc },
})

const profile = (versions, current = "0.4.0") => ({
  profileId: "staging-v5",
  network: "testnet",
  current,
  versions,
})

const manifest = (
  v2History,
  v1 = { current: { portal: V1_PORTAL, timestamp: PINNED_AT }, history: [] },
) => ({
  schemaVersion: "3",
  versions: {
    v1,
    ...(v2History
      ? {
          v2: {
            current: { portal: V2_PORTAL, timestamp: "2026-09-03T00:00:00.000Z" },
            history: v2History,
          },
        }
      : {}),
  },
})

function harness({ profileDoc, manifestDoc, s3 = "ok", bucket = "test-bucket" }) {
  const dir = mkdtempSync(join(tmpdir(), "seed-envelope-"))
  const bin = join(dir, "bin")
  const profilePath = join(dir, "profile.json")
  const manifestPath = join(dir, "manifest.json")
  const slicePath = join(dir, "run", "contracts.json")
  if (profileDoc) writeFileSync(profilePath, JSON.stringify(profileDoc))
  writeFileSync(manifestPath, JSON.stringify(manifestDoc ?? manifest()))
  const aws = join(bin, "aws")
  mkdirSync(bin, { recursive: true })
  mkdirSync(dirname(slicePath), { recursive: true })
  writeFileSync(
    aws,
    `#!/usr/bin/env bash
case "${s3}" in
  ok) cp "${profilePath}" "\${@: -1}" ;;
  missing) echo "An error occurred (NoSuchKey) when calling the GetObject operation" >&2; exit 254 ;;
  *) echo "An error occurred (AccessDenied) when calling the GetObject operation" >&2; exit 254 ;;
esac
`,
  )
  chmodSync(aws, 0o755)
  const facts = join(bin, "read-ssm-facts.sh")
  writeFileSync(facts, `#!/usr/bin/env bash\necho ${bucket}\necho EDIST\n`)
  chmodSync(facts, 0o755)
  return { slicePath, manifestPath, bin, facts }
}

function run(h, { stack, manifestUrl } = {}) {
  return spawnSync("bash", [SCRIPT, "seed-envelope", "staging"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${h.bin}:${process.env.PATH}`,
      READ_SSM_FACTS_BIN: h.facts,
      MANIFEST_AZTEC_VERSION: "v5",
      MANIFEST_SLICE_PATH: h.slicePath,
      OXIDE_STACK: stack ?? "v1",
      OXIDE_MANIFEST_URL: manifestUrl ?? `file://${h.manifestPath}`,
    },
  })
}

test("same stack: the slice carries the published profile's live contracts", () => {
  const h = harness({ profileDoc: profile({ "0.4.0": entry("v1") }) })
  const r = run(h, { stack: "v1" })
  assert.equal(r.status, 0, r.stderr)
  const slice = JSON.parse(readFileSync(h.slicePath, "utf8"))
  assert.equal(slice.contracts.claimFpc.address, CLAIM_FPC)
  assert.deepEqual(slice.contracts.claimFpc.meta.policyManifest, { v: 1 })
})

test("stack change: proceeds when the new label's history names the prior stack's portal", () => {
  const h = harness({
    profileDoc: profile({ "0.4.0": entry("v1") }),
    manifestDoc: manifest([{ portal: V1_PORTAL.toLowerCase() }]),
  })
  const r = run(h, { stack: "v2" })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(JSON.parse(readFileSync(h.slicePath, "utf8")).contracts.claimFpc.address, CLAIM_FPC)
})

test("stack change: refuses when the new label's history lacks the prior stack's portal", () => {
  const h = harness({ profileDoc: profile({ "0.4.0": entry("v1") }), manifestDoc: manifest([]) })
  const r = run(h, { stack: "v2" })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /v1/)
  assert.match(r.stderr, /v2/)
  assert.match(r.stderr, /migrate-from/)
  assert.equal(existsSync(h.slicePath), false)
})

test("stack change: refuses when the live entry carries no ClaimFPC policy to retire", () => {
  const h = harness({
    profileDoc: profile({ "0.4.0": entry("v1", { address: CLAIM_FPC, meta: {} }) }),
    manifestDoc: manifest([{ portal: V1_PORTAL }]),
  })
  const r = run(h, { stack: "v2" })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /ClaimFPC/)
})

test("stack change: refuses when the manifest cannot be read", () => {
  const h = harness({ profileDoc: profile({ "0.4.0": entry("v1") }) })
  const r = run(h, { stack: "v2", manifestUrl: `file://${h.manifestPath}.absent` })
  assert.equal(r.status, 1)
})

test("no published profile: nothing to carry, no slice file", () => {
  const h = harness({ s3: "missing" })
  const r = run(h, { stack: "v2" })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(existsSync(h.slicePath), false)
})

test("unreadable store: fails closed", () => {
  const h = harness({ s3: "error" })
  const r = run(h, { stack: "v1" })
  assert.equal(r.status, 1)
  assert.equal(existsSync(h.slicePath), false)
})

test("promoted nothing yet: nothing to carry", () => {
  const h = harness({ profileDoc: profile({ "0.1.0": entry("v1") }, "") })
  const r = run(h, { stack: "v2" })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(existsSync(h.slicePath), false)
})

test("same stack: an existing meta.retired[] rides along for the carry", () => {
  const retired = [{ address: "0x" + "b".repeat(64), policyManifest: { v: 0 } }]
  const h = harness({
    profileDoc: profile({
      "0.4.0": entry("v1", { address: CLAIM_FPC, meta: { policyManifest: { v: 1 }, retired } }),
    }),
  })
  const r = run(h, { stack: "v1" })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(
    JSON.parse(readFileSync(h.slicePath, "utf8")).contracts.claimFpc.meta.retired,
    retired,
  )
})

test("stack change: the prior portal is the entry the profile pinned by timestamp, not the label's current", () => {
  const rolledV1 = {
    current: {
      portal: "0x2222222222222222222222222222222222222222",
      timestamp: "2026-09-02T12:00:00.000Z",
    },
    history: [{ portal: V1_PORTAL, timestamp: PINNED_AT }],
  }
  const ok = harness({
    profileDoc: profile({ "0.4.0": entry("v1") }),
    manifestDoc: manifest([{ portal: V1_PORTAL, timestamp: PINNED_AT }], rolledV1),
  })
  assert.equal(run(ok, { stack: "v2" }).status, 0)
  const onlyCurrent = harness({
    profileDoc: profile({ "0.4.0": entry("v1") }),
    manifestDoc: manifest([rolledV1.current], rolledV1),
  })
  const r = run(onlyCurrent, { stack: "v2" })
  assert.equal(r.status, 1)
  assert.match(r.stderr, new RegExp(V1_PORTAL))
})

test("config-service infra disabled: nothing to carry, no slice file", () => {
  const h = harness({ profileDoc: profile({ "0.4.0": entry("v1") }), bucket: "NONE" })
  const r = run(h, { stack: "v2" })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(existsSync(h.slicePath), false)
})

test("the usage line names seed-envelope", () => {
  const r = spawnSync("bash", [SCRIPT], { cwd: REPO_ROOT, encoding: "utf8" })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /seed-envelope/)
})
