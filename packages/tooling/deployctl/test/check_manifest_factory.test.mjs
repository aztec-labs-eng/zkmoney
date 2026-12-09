import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
const SCRIPT = join(REPO_ROOT, "packages/tooling/deployctl/bash/contracts/check_manifest_factory.sh")
const PORTAL = "0x92308cE04e2416f20b03e941a14F9238C3603334"
const FACTORY = "0x1111111111111111111111111111111111111111"

function run(doc, env) {
  const dir = mkdtempSync(join(tmpdir(), "factory-gate-"))
  const path = join(dir, "manifest.json")
  writeFileSync(path, JSON.stringify(doc))
  return spawnSync("bash", [SCRIPT], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      OXIDE_MANIFEST_URL: `file://${path}`,
      OXIDE_PORTAL: "",
      ...env,
    },
  })
}

const v4 = (factory = FACTORY) => ({
  schemaVersion: "4",
  deployments: [{ schemaVersion: "1", portal: PORTAL, accountFactory: factory }],
})
const OTHER_PORTAL = "0x" + "5".repeat(40)
const v5 = (factory = FACTORY) => ({
  schemaVersion: "5",
  deployments: [
    {
      label: "dep-1",
      accountFactory: factory,
      bridges: [
        { key: "dai", portal: PORTAL },
        { key: "susds", portal: OTHER_PORTAL },
      ],
    },
  ],
})
const v3 = () => ({
  schemaVersion: "3",
  shared: { accountFactory: FACTORY },
  versions: { v1: { current: { portal: PORTAL } } },
})

test("portal pin: passes on the pinned entry's factory, compared lowercase", () => {
  const r = run(v4(), { OXIDE_PORTAL: PORTAL.toLowerCase() })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, new RegExp(FACTORY))
})

test("portal pin: refuses a document without the pinned portal, naming the available ones", () => {
  const r = run(v4(), { OXIDE_PORTAL: "0x" + "2".repeat(40) })
  assert.equal(r.status, 1)
  assert.match(r.stderr, new RegExp(PORTAL))
})

test("portal pin: refuses a zero factory and a v3 document", () => {
  assert.equal(run(v4("0x" + "0".repeat(40)), { OXIDE_PORTAL: PORTAL }).status, 1)
  const r = run(v3(), { OXIDE_PORTAL: PORTAL })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /expected "4" or "5"/)
})

test("schema 5: passes on either bridge's portal with the deployment's factory", () => {
  for (const pin of [PORTAL.toLowerCase(), OTHER_PORTAL]) {
    const r = run(v5(), { OXIDE_PORTAL: pin })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, new RegExp(FACTORY))
  }
})

test("schema 5: refuses a zero factory, and names every bridge's portal when the pin is missing", () => {
  assert.equal(run(v5("0x" + "0".repeat(40)), { OXIDE_PORTAL: PORTAL }).status, 1)
  const r = run(v5(), { OXIDE_PORTAL: "0x" + "2".repeat(40) })
  assert.equal(r.status, 1)
  assert.match(r.stderr, new RegExp(`${PORTAL}, ${OTHER_PORTAL}`))
})

test("schema 5: bridges share their deployment's label; two bridges on one portal or two deployments on one label are refused", () => {
  const onePortal = v5()
  onePortal.deployments[0].bridges[1].portal = PORTAL.toLowerCase()
  const p = run(onePortal, { OXIDE_PORTAL: PORTAL })
  assert.equal(p.status, 1)
  assert.match(p.stderr, /share portal 0x92308c/)
  const oneLabel = v5()
  oneLabel.deployments.push({
    ...oneLabel.deployments[0],
    bridges: [{ key: "dai", portal: "0x" + "6".repeat(40) }],
  })
  const l = run(oneLabel, { OXIDE_PORTAL: PORTAL })
  assert.equal(l.status, 1)
  assert.match(l.stderr, /share label dep-1/)
})

test("refuses to run without OXIDE_PORTAL", () => {
  const r = run(v4())
  assert.equal(r.status, 1)
  assert.match(r.stderr, /OXIDE_PORTAL/)
})

test("refuses any duplicate portal or label in the document before selecting the pin", () => {
  const OTHER = "0x" + "3".repeat(40)
  const twicePinned = v4()
  twicePinned.deployments.push({ ...twicePinned.deployments[0], portal: PORTAL.toLowerCase() })
  const p = run(twicePinned, { OXIDE_PORTAL: PORTAL })
  assert.equal(p.status, 1)
  assert.match(p.stderr, /share portal 0x92308c/)
  const elsewhere = v4()
  elsewhere.deployments.push(
    { ...elsewhere.deployments[0], label: "v2", portal: OTHER },
    { ...elsewhere.deployments[0], label: "v3", portal: OTHER.toUpperCase().replace("0X", "0x") },
  )
  assert.equal(run(elsewhere, { OXIDE_PORTAL: PORTAL }).status, 1, "duplicate portal off the pin")
  const sameLabel = v4()
  sameLabel.deployments[0].label = "v1"
  sameLabel.deployments.push({ ...sameLabel.deployments[0], portal: OTHER })
  const l = run(sameLabel, { OXIDE_PORTAL: PORTAL })
  assert.equal(l.status, 1)
  assert.match(l.stderr, /share label v1/)
})

test("playground factory gate requires the pinned bytes, DAI Portal, and account factory", () => {
  const doc = v5()
  const sha256 = createHash("sha256").update(JSON.stringify(doc)).digest("hex")
  const env = {
    OXIDE_PORTAL: PORTAL.toLowerCase(),
    PLAYGROUND_APP_MANIFEST_SHA256: sha256,
    PLAYGROUND_APP_ACCOUNT_FACTORY: FACTORY,
  }
  const good = run(doc, env)
  assert.equal(good.status, 0, good.stderr)
  for (const [input, overrides, message] of [
    [v5("0x" + "2".repeat(40)), {}, /bytes differ/],
    [doc, { OXIDE_PORTAL: OTHER_PORTAL }, /does not identify its DAI Portal/],
    [doc, { PLAYGROUND_APP_ACCOUNT_FACTORY: "0x" + "2".repeat(40) }, /accountFactory differs/],
  ]) {
    const result = run(input, { ...env, ...overrides })
    assert.equal(result.status, 1)
    assert.match(result.stderr, message)
  }
})
