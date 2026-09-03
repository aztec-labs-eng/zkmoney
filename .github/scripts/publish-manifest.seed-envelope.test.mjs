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
const V2_PORTAL = "0x5fdbD120F30714C7e0d28576dA03e92Fe1962d02"
const CLAIM_FPC = "0x245973e79fc16fa42353cc5a1d4f29ea3536d0240051e7bd69fe38b706c68e1a"
const PINNED_AT = "2026-09-01T20:52:40.152Z"
const POLICY = { address: CLAIM_FPC, meta: { policyManifest: { v: 1 } } }

const entry = (oxide, claimFpc = POLICY) => ({ oxide, contracts: { claimFpc } })
const live = (oxide, claimFpc) => ({
  current: "0.4.0",
  versions: { "0.4.0": entry(oxide, claimFpc) },
})
const v4 = (portals) => ({
  deployments: portals.map(([portal, rollupVersion = "1821665230"]) => ({ portal, rollupVersion })),
})
const v3 = (timestamp = PINNED_AT) => ({
  versions: { v1: { current: { portal: V1_PORTAL, timestamp }, history: [] } },
})
const v3Oxide = (h) => ({ manifestUrl: h.priorUrl, stack: "v1", expectedEntryTimestamp: PINNED_AT })
const v4Oxide = (h, portal) => ({
  manifestUrl: h.manifestUrl,
  stack: "v1",
  portal,
  expectedEntryTimestamp: PINNED_AT,
})

function harness({
  profile,
  manifestDoc = v4([[V1_PORTAL], [V2_PORTAL]]),
  priorDoc = v3(),
  s3 = "ok",
  bucket = "test-bucket",
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "seed-envelope-"))
  const bin = join(dir, "bin")
  const profilePath = join(dir, "profile.json")
  const manifestPath = join(dir, "manifest.v4.json")
  const priorPath = join(dir, "manifest.v3.json")
  const slicePath = join(dir, "run", "contracts.json")
  mkdirSync(bin, { recursive: true })
  mkdirSync(dirname(slicePath), { recursive: true })
  writeFileSync(manifestPath, JSON.stringify(manifestDoc))
  writeFileSync(priorPath, JSON.stringify(priorDoc))
  writeFileSync(
    join(bin, "aws"),
    `#!/usr/bin/env bash
case "${s3}" in
  ok) cp "${profilePath}" "\${@: -1}" ;;
  missing) echo "An error occurred (NoSuchKey) when calling the GetObject operation" >&2; exit 254 ;;
  *) echo "An error occurred (AccessDenied) when calling the GetObject operation" >&2; exit 254 ;;
esac
`,
  )
  chmodSync(join(bin, "aws"), 0o755)
  writeFileSync(join(bin, "read-ssm-facts.sh"), `#!/usr/bin/env bash\necho ${bucket}\necho EDIST\n`)
  chmodSync(join(bin, "read-ssm-facts.sh"), 0o755)
  const h = {
    slicePath,
    manifestUrl: `file://${manifestPath}`,
    priorUrl: `file://${priorPath}`,
    bin,
  }
  if (profile) writeFileSync(profilePath, JSON.stringify(profile(h)))
  return h
}

function run(h, { portal, stack } = {}) {
  return spawnSync("bash", [SCRIPT, "seed-envelope", "staging"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${h.bin}:${process.env.PATH}`,
      READ_SSM_FACTS_BIN: join(h.bin, "read-ssm-facts.sh"),
      MANIFEST_AZTEC_VERSION: "v5",
      MANIFEST_SLICE_PATH: h.slicePath,
      OXIDE_PORTAL: portal ?? "",
      OXIDE_STACK: stack ?? "",
      OXIDE_MANIFEST_URL: h.manifestUrl,
    },
  })
}

const slice = (h) => JSON.parse(readFileSync(h.slicePath, "utf8"))

test("same portal: the slice carries the live contracts and an existing retired list", () => {
  const retired = [{ address: "0x" + "b".repeat(64), policyManifest: { v: 0 } }]
  const h = harness({
    profile: (h) => live(v4Oxide(h, V1_PORTAL), { ...POLICY, meta: { ...POLICY.meta, retired } }),
  })
  const r = run(h, { portal: V1_PORTAL.toLowerCase() })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(slice(h).contracts.claimFpc.address, CLAIM_FPC)
  assert.deepEqual(slice(h).contracts.claimFpc.meta.retired, retired)
})

test("portal repoint: proceeds when both portals sit in the v4 document on one rollup", () => {
  const h = harness({ profile: (h) => live(v4Oxide(h, V1_PORTAL)) })
  const r = run(h, { portal: V2_PORTAL })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /1821665230/)
  assert.equal(slice(h).contracts.claimFpc.address, CLAIM_FPC)
})

test("portal repoint: refuses a missing pinned portal, a missing live portal, and a rollup mismatch", () => {
  for (const [manifestDoc, expected] of [
    [v4([[V1_PORTAL]]), /pinned portal/],
    [v4([[V2_PORTAL]]), /live portal/],
    [v4([[V1_PORTAL], [V2_PORTAL, "999"]]), /rollup/],
  ]) {
    const h = harness({ profile: (h) => live(v4Oxide(h, V1_PORTAL)), manifestDoc })
    const r = run(h, { portal: V2_PORTAL })
    assert.equal(r.status, 1, `${expected}: ${r.stderr}`)
    assert.match(r.stderr, expected)
    assert.match(r.stderr, new RegExp(V1_PORTAL), `${expected}`)
    assert.match(r.stderr, new RegExp(V2_PORTAL), `${expected}`)
    assert.equal(existsSync(h.slicePath), false, `${expected}`)
  }
})

test("portal repoint: refuses a live entry without a ClaimFPC policy to retire", () => {
  const h = harness({
    profile: (h) => live(v4Oxide(h, V1_PORTAL), { address: CLAIM_FPC, meta: {} }),
  })
  const r = run(h, { portal: V2_PORTAL })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /ClaimFPC/)
})

test("v3-pinned live entry: its portal is resolved by manifest + pinned timestamp", () => {
  const h = harness({ profile: (h) => live(v3Oxide(h)) })
  assert.equal(run(h, { portal: V1_PORTAL }).status, 0, "same portal")
  assert.equal(run(h, { portal: V2_PORTAL }).status, 0, "repoint")
  const stale = harness({
    profile: (h) => live(v3Oxide(h)),
    priorDoc: v3("2026-01-01T00:00:00.000Z"),
  })
  const r = run(stale, { portal: V1_PORTAL })
  assert.equal(r.status, 1, "stale pin")
  assert.match(r.stderr, /no entry published at/)
})

test("stack pin: seeds on the same stack, refuses a stack change and a downgrade from a portal pin", () => {
  const same = harness({ profile: (h) => live(v3Oxide(h)) })
  assert.equal(run(same, { stack: "v1" }).status, 0, "same stack")
  assert.equal(slice(same).contracts.claimFpc.address, CLAIM_FPC)
  const change = run(same, { stack: "v2" })
  assert.equal(change.status, 1, "stack change")
  assert.match(change.stderr, /not supported/)
  const down = harness({ profile: (h) => live(v4Oxide(h, V1_PORTAL)) })
  const r = run(down, { stack: "v1" })
  assert.equal(r.status, 1, "downgrade")
  assert.match(r.stderr, /set OXIDE_PORTAL/)
})

test("nothing to carry: no object, promoted nothing, infra disabled; a read error fails closed", () => {
  const missing = harness({ s3: "missing" })
  assert.equal(run(missing, { portal: V2_PORTAL }).status, 0, "no object")
  assert.equal(existsSync(missing.slicePath), false, "no object")
  const none = harness({
    profile: (h) => ({ current: "", versions: { "0.1.0": entry(v3Oxide(h)) } }),
  })
  assert.equal(run(none, { portal: V2_PORTAL }).status, 0, "promoted nothing")
  assert.equal(existsSync(none.slicePath), false, "promoted nothing")
  const disabled = harness({ profile: (h) => live(v4Oxide(h, V1_PORTAL)), bucket: "NONE" })
  assert.equal(run(disabled, { portal: V2_PORTAL }).status, 0, "infra disabled")
  const broken = harness({ s3: "error" })
  assert.equal(run(broken, { portal: V1_PORTAL }).status, 1, "read error")
})

test("the usage line names seed-envelope", () => {
  const r = spawnSync("bash", [SCRIPT], { cwd: REPO_ROOT, encoding: "utf8" })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /seed-envelope/)
})
