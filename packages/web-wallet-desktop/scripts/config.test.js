"use strict"
const { test } = require("node:test")
const assert = require("node:assert/strict")
const { composeLauncherConfig } = require("./compose-config")
const defaults = require("../config/default.json")

for (const [pageHostname, passkeyRpId] of [
  ["wallet.zk.money", "auth.zk.money"],
  ["wallet.staging.zk.money", "staging.zk.money"],
  ["localhost", "localhost"],
]) {
  test(`page ${pageHostname} uses RP ${passkeyRpId}`, () => {
    const config = composeLauncherConfig(defaults, { pageHostname, passkeyRpId })
    assert.equal(config.hostname, pageHostname)
    assert.equal(config.passkeyRpId, passkeyRpId)
    assert.equal(config.localPort, pageHostname === "localhost" ? 5173 : 0)
  })
}
test("refuses metadata without a page hostname", () => {
  assert.throws(() => composeLauncherConfig(defaults, { passkeyRpId: "auth.zk.money" }), /Invalid hostname/)
})

test("packaged metadata is checked outside the app archive", () => {
  const fs = require("node:fs")
  const os = require("node:os")
  const path = require("node:path")
  const { loadConfig } = require("../src/config")
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-rp-"))
  try {
    const appRoot = path.join(root, "app.asar")
    fs.mkdirSync(path.join(appRoot, "config"), { recursive: true })
    const metadata = { pageHostname: "wallet.zk.money", passkeyRpId: "auth.zk.money" }
    fs.writeFileSync(
      path.join(appRoot, "config/default.json"),
      JSON.stringify(composeLauncherConfig(defaults, metadata)),
    )
    const metaPath = path.join(root, "build-meta.json")
    fs.writeFileSync(metaPath, JSON.stringify(metadata))
    assert.equal(loadConfig(appRoot, metaPath).hostname, "wallet.zk.money")
    fs.writeFileSync(metaPath, JSON.stringify({ ...metadata, passkeyRpId: "staging.zk.money" }))
    assert.throws(() => loadConfig(appRoot, metaPath), /differs from the bundled wallet/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
