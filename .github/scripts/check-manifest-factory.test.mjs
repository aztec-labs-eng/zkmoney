// Run: node --test .github/scripts/check-manifest-factory.test.mjs

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const SCRIPT = join(REPO_ROOT, ".github/scripts/check-manifest-factory.sh")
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
      OXIDE_STACK: "",
      OXIDE_VERSION: "",
      OXIDE_PORTAL: "",
      ...env,
    },
  })
}

const v4 = (factory = FACTORY) => ({
  schemaVersion: "4",
  deployments: [{ schemaVersion: "1", portal: PORTAL, accountFactory: factory }],
})
const v3 = (factory = FACTORY) => ({
  schemaVersion: "3",
  shared: { accountFactory: factory },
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
  assert.match(r.stderr, /schema 4/)
})

test("stack pin: the v3 gate is unchanged", () => {
  assert.equal(run(v3(), { OXIDE_STACK: "v1" }).status, 0)
  assert.equal(run(v3("0x" + "0".repeat(40)), { OXIDE_STACK: "v1" }).status, 1)
  assert.equal(run(v3(), { OXIDE_STACK: "v9" }).status, 1)
})
