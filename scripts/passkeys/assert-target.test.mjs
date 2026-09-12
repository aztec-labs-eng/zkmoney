import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { webPasskeyBuildPlugin } from "../../packages/passkey-web/dist/index.js"

const script = fileURLToPath(new URL("./assert-target.mjs", import.meta.url))
function check(t, target, environment) {
  const directory = mkdtempSync(join(tmpdir(), "passkey-target-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  if (target !== undefined) writeFileSync(join(directory, "passkey-target.json"), JSON.stringify(target))
  return spawnSync(process.execPath, [script, directory, environment], { encoding: "utf8" })
}

for (const environment of ["production", "staging", "preview", "local"]) {
  test(`the built policy emits a deployable ${environment} target`, (t) => {
    let target
    webPasskeyBuildPlugin({ VITE_PASSKEY_ENVIRONMENT: environment }).generateBundle.call({
      emitFile(asset) {
        assert.equal(asset.fileName, "passkey-target.json")
        target = JSON.parse(asset.source)
      },
    })
    assert.ok(target)
    const result = check(t, target, environment)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /Passkey target verified/)
  })
}

for (const environment of ["staging", "preview", "local"]) {
  for (const claimedEnvironment of [environment, "production"]) {
    test(`${environment} rejects the root RP even when the artifact claims ${claimedEnvironment}`, (t) => {
      const result = check(t, { environment: claimedEnvironment, rpId: "zk.money" }, environment)
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /zk\.money passkey RP may only ship in production builds/)
    })
  }
}

test("production rejects a bundle built for staging", (t) => {
  const result = check(t, { environment: "staging", rpId: "staging.zk.money" }, "production")
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /expected production \/ zk\.money/)
})

test("production rejects the previous auth RP", (t) => {
  assert.notEqual(check(t, { environment: "production", rpId: "auth.zk.money" }, "production").status, 0)
})

test("missing or malformed target metadata cannot be published", (t) => {
  for (const target of [undefined, null, {}, { environment: "production" }]) {
    assert.notEqual(check(t, target, "production").status, 0)
  }
})

test("unknown deployment environments cannot be published", (t) => {
  const result = check(t, { environment: "prod", rpId: "zk.money" }, "prod")
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Unknown deployment environment/)
})
