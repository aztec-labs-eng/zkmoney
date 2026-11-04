"use strict"
const { test } = require("node:test")
const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const {
  BUNDLE_NAMES,
  bundleUrls,
  installBundle,
  readPin,
  targetsFrom,
  verifySha256,
} = require("./fetch-tor")

function withDir(body) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-fetch-tor-"))
  try {
    body(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test("package.json pins a SHA-256 for every supported target", () => {
  const pin = readPin()
  assert.deepEqual(Object.keys(pin.sha256).sort(), Object.keys(BUNDLE_NAMES).sort())
  for (const digest of Object.values(pin.sha256)) assert.match(digest, /^[0-9a-f]{64}$/)
})

test("bundle URLs name the Tor Project's archive for the target", () => {
  assert.deepEqual(bundleUrls("16.0", "darwin-arm64"), [
    "https://dist.torproject.org/torbrowser/16.0/tor-expert-bundle-macos-aarch64-16.0.tar.gz",
    "https://archive.torproject.org/tor-package-archive/torbrowser/16.0/" +
      "tor-expert-bundle-macos-aarch64-16.0.tar.gz",
  ])
  assert.throws(() => bundleUrls("16.0", "linux-arm64"), /No Tor bundle for linux-arm64/)
})

test("verifySha256 refuses a bundle whose digest differs", () => {
  withDir((root) => {
    const file = path.join(root, "bundle.tar.gz")
    fs.writeFileSync(file, "bundle")
    const digest = crypto.createHash("sha256").update("bundle").digest("hex")
    verifySha256(file, digest)
    assert.throws(() => verifySha256(file, "0".repeat(64)), /SHA-256 mismatch/)
    assert.throws(() => verifySha256(file, "PLACEHOLDER"), /not a hex digest/)
  })
})

test("installs the client, its libraries and GeoIP, without transports", () => {
  withDir((root) => {
    const extracted = path.join(root, "extracted")
    fs.mkdirSync(path.join(extracted, "tor", "pluggable_transports"), { recursive: true })
    fs.mkdirSync(path.join(extracted, "data"))
    for (const name of ["tor.exe", "tor-gencert.exe"]) {
      fs.writeFileSync(path.join(extracted, "tor", name), name)
    }
    fs.writeFileSync(path.join(extracted, "tor", "pluggable_transports", "lyrebird.exe"), "")
    for (const name of ["geoip", "geoip6", "torrc-defaults"]) {
      fs.writeFileSync(path.join(extracted, "data", name), name)
    }
    const outDir = path.join(root, "out")
    installBundle(extracted, outDir, "win32-x64")
    assert.deepEqual(fs.readdirSync(outDir).sort(), ["geoip", "geoip6", "tor.exe"])
    assert.throws(() => installBundle(extracted, outDir, "linux-x64"), /Bundle has no tor\/tor/)
  })
})

test("targets default to this machine and expand all", () => {
  assert.deepEqual(targetsFrom([]), [`${process.platform}-${process.arch}`])
  assert.deepEqual(targetsFrom(["all"]), Object.keys(BUNDLE_NAMES))
  assert.deepEqual(targetsFrom(["win32-x64"]), ["win32-x64"])
})
