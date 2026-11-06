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
const POLICY = { address: CLAIM_FPC, meta: { policyManifest: { v: 1 } } }

const entry = (oxide, claimFpc = POLICY) => ({ oxide, contracts: { claimFpc } })
const live = (oxide, claimFpc, rollupVersion = "1821665230") => ({
  shared: { rollupVersion },
  current: "0.4.0",
  versions: { "0.4.0": entry(oxide, claimFpc) },
})
const v4 = (portals) => ({
  schemaVersion: "4",
  deployments: portals.map(([portal, rollupVersion = "1821665230"]) => ({ portal, rollupVersion })),
})
const v5 = (deployments) => ({
  schemaVersion: "5",
  deployments: deployments.map(([portals, rollupVersion = "1821665230"], i) => ({
    label: `dep-${i}`,
    rollupVersion,
    bridges: portals.map((portal) => ({ portal })),
  })),
})
const portalless = (h) => ({ manifestUrl: h.manifestUrl })
const v4Oxide = (h, portal) => ({ manifestUrl: h.manifestUrl, portal })

function harness({
  profile,
  manifestDoc = v4([[V1_PORTAL], [V2_PORTAL]]),
  s3 = "ok",
  bucket = "test-bucket",
  legacy = false,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "seed-envelope-"))
  const bin = join(dir, "bin")
  const profilePath = join(dir, "profile.json")
  const manifestPath = join(dir, "manifest.v4.json")
  const slicePath = join(dir, "run", "contracts.json")
  mkdirSync(bin, { recursive: true })
  mkdirSync(dirname(slicePath), { recursive: true })
  writeFileSync(manifestPath, JSON.stringify(manifestDoc))
  writeFileSync(
    join(bin, "aws"),
    // The store: current.json answers per ${s3}; the version prefix is empty; the legacy document is
    // present only when the case says so.
    `#!/usr/bin/env bash
case "$2" in
  list-objects-v2) echo '{"Contents": []}' ;;
  head-object)
    if [ "${legacy}" = true ]; then echo '{"ETag": "\\"e\\"", "Metadata": {}}'
    else echo "An error occurred (404) when calling the HeadObject operation: Not Found" >&2; exit 254; fi ;;
  get-object)
    case "${s3}" in
      ok) cp "${profilePath}" "\${@: -1}" ;;
      missing) echo "An error occurred (NoSuchKey) when calling the GetObject operation" >&2; exit 254 ;;
      *) echo "An error occurred (AccessDenied) when calling the GetObject operation" >&2; exit 254 ;;
    esac ;;
  *) echo "unexpected aws call: $*" >&2; exit 99 ;;
esac
`,
  )
  chmodSync(join(bin, "aws"), 0o755)
  writeFileSync(join(bin, "read-ssm-facts.sh"), `#!/usr/bin/env bash\necho ${bucket}\necho EDIST\n`)
  chmodSync(join(bin, "read-ssm-facts.sh"), 0o755)
  const h = {
    slicePath,
    manifestUrl: `file://${manifestPath}`,
    bin,
    targetsDir: join(dir, "targets"),
  }
  if (profile) writeFileSync(profilePath, JSON.stringify(profile(h)))
  return h
}

function run(h, { portal, manifestUrl = h.manifestUrl } = {}) {
  return spawnSync("bash", [SCRIPT, "seed-envelope", "staging"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${h.bin}:${process.env.PATH}`,
      READ_SSM_FACTS_BIN: join(h.bin, "read-ssm-facts.sh"),
      DEPLOY_TARGETS_DIR: h.targetsDir,
      MANIFEST_AZTEC_VERSION: "v5",
      MANIFEST_SLICE_PATH: h.slicePath,
      OXIDE_PORTAL: portal ?? "",
      OXIDE_MANIFEST_URL: manifestUrl,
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

test("same portal: refuses a profile on another rollup than the pinned deployment", () => {
  const h = harness({ profile: (h) => live(v4Oxide(h, V1_PORTAL), POLICY, "999") })
  const r = run(h, { portal: V1_PORTAL })
  assert.equal(r.status, 1, r.stderr)
  assert.match(r.stderr, /rollup 999 .* rollup 1821665230/)
  assert.equal(existsSync(h.slicePath), false)
  const gone = harness({
    profile: (h) => live(v4Oxide(h, V1_PORTAL)),
    manifestDoc: v4([[V2_PORTAL]]),
  })
  const g = run(gone, { portal: V1_PORTAL })
  assert.equal(g.status, 1, g.stderr)
  assert.match(g.stderr, /no entry for the pinned portal/)
})

test("portal repoint: proceeds when both portals sit in the v4 document on one rollup", () => {
  const h = harness({ profile: (h) => live(v4Oxide(h, V1_PORTAL)) })
  const r = run(h, { portal: V2_PORTAL })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /1821665230/)
  assert.equal(slice(h).contracts.claimFpc.address, CLAIM_FPC)
})

test("portal repoint: reads a schema 5 document's bridges as its portals", () => {
  const h = harness({
    profile: (h) => live(v4Oxide(h, V1_PORTAL)),
    manifestDoc: v5([[[V1_PORTAL, V2_PORTAL]]]),
  })
  const r = run(h, { portal: V2_PORTAL })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /1821665230/)
  const split = harness({
    profile: (h) => live(v4Oxide(h, V1_PORTAL)),
    manifestDoc: v5([[[V1_PORTAL]], [[V2_PORTAL], "999"]]),
  })
  const m = run(split, { portal: V2_PORTAL })
  assert.equal(m.status, 1, m.stderr)
  assert.match(m.stderr, /on rollup 1821665230 but the pinned deployment .* on rollup 999/)
})

test("portal repoint: a missing live portal starts with no ClaimFPC history", () => {
  const retired = [{ address: "0x" + "b".repeat(64), policyManifest: { v: 0 } }]
  const h = harness({
    profile: (h) => live(v4Oxide(h, V1_PORTAL), { ...POLICY, meta: { ...POLICY.meta, retired } }),
    manifestDoc: v4([[V2_PORTAL]]),
  })
  const r = run(h, { portal: V2_PORTAL })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stderr, /::warning::seed-envelope: no entry for the live portal/)
  assert.match(r.stderr, /without previous ClaimFPC history/)
  assert.deepEqual(slice(h), { contracts: {} })
})

test("portal repoint: refuses a missing pinned portal or a rollup mismatch", () => {
  for (const [manifestDoc, expected] of [
    [v4([[V1_PORTAL]]), /pinned portal/],
    [v4([[V1_PORTAL], [V2_PORTAL, "999"]]), /rollup/],
    [v4([[V2_PORTAL, "999"]]), /rollup/],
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

test("refuses a live entry that pins no portal, and a run without OXIDE_PORTAL", () => {
  const h = harness({ profile: (h) => live(portalless(h)) })
  const r = run(h, { portal: V1_PORTAL })
  assert.equal(r.status, 1, "no portal on the live entry")
  assert.match(r.stderr, /pins no portal/)
  assert.equal(existsSync(h.slicePath), false)
  const unset = run(harness({ profile: (h) => live(v4Oxide(h, V1_PORTAL)) }))
  assert.equal(unset.status, 1, "OXIDE_PORTAL unset")
  assert.match(unset.stderr, /OXIDE_PORTAL/)
})

test("nothing to carry: no object, promoted nothing, infra disabled — with no manifest pointer at all; a read error fails closed", () => {
  const noPointer = { manifestUrl: "" }
  const missing = harness({ s3: "missing" })
  assert.equal(run(missing, noPointer).status, 0, "no object")
  assert.equal(existsSync(missing.slicePath), false, "no object")
  const none = harness({
    profile: (h) => ({ current: "", versions: { "0.1.0": entry(v4Oxide(h, V1_PORTAL)) } }),
  })
  assert.equal(run(none, noPointer).status, 0, "promoted nothing")
  assert.equal(existsSync(none.slicePath), false, "promoted nothing")
  const disabled = harness({ profile: (h) => live(v4Oxide(h, V1_PORTAL)), bucket: "NONE" })
  assert.equal(run(disabled, noPointer).status, 0, "infra disabled")
  const broken = harness({ s3: "error" })
  assert.equal(run(broken, { portal: V1_PORTAL }).status, 1, "read error")
})

test("refuses to seed from a store that still holds only the legacy document", () => {
  const h = harness({ s3: "missing", legacy: true })
  const r = run(h, { portal: V1_PORTAL })
  assert.equal(r.status, 1, r.stderr)
  assert.match(r.stderr, /migrate the store first/)
  assert.match(r.stderr, /publish:profile -- --profile "\/tmp\/staging-v5.json"/)
  assert.match(
    r.stderr,
    /--generation "v5" --bucket "test-bucket" --distribution "EDIST" --no-stamp/,
  )
  assert.equal(existsSync(h.slicePath), false)
})

test("the usage line names seed-envelope", () => {
  const r = spawnSync("bash", [SCRIPT], { cwd: REPO_ROOT, encoding: "utf8" })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /seed-envelope/)
})
