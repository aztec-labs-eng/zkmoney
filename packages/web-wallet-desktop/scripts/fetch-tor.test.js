"use strict"
const { test } = require("node:test")
const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const fs = require("node:fs")
const os = require("node:os")
const https = require("node:https")
const path = require("node:path")
const { once } = require("node:events")
const { loadOrCreateCertificate } = require("../src/tls")
const {
  BUNDLE_NAMES,
  bundleFiles,
  bundleUrls,
  download,
  fetchTor,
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

// The Windows bundle's layout, as the Tor Project ships it.
function windowsBundle(root) {
  const extracted = path.join(root, "extracted")
  fs.mkdirSync(path.join(extracted, "tor", "pluggable_transports"), { recursive: true })
  fs.mkdirSync(path.join(extracted, "data"))
  fs.mkdirSync(path.join(extracted, "docs"))
  for (const name of ["tor.exe", "tor-gencert.exe"]) {
    fs.writeFileSync(path.join(extracted, "tor", name), name)
  }
  fs.writeFileSync(path.join(extracted, "tor", "pluggable_transports", "lyrebird.exe"), "")
  for (const name of ["geoip", "geoip6", "torrc-defaults"]) {
    fs.writeFileSync(path.join(extracted, "data", name), name)
  }
  for (const name of ["tor.txt", "openssl.txt", "libevent.txt", "zlib.txt", "lyrebird.txt"]) {
    fs.writeFileSync(path.join(extracted, "docs", name), name)
  }
  return extracted
}

test("installs the client, GeoIP and licenses, without transports", () => {
  withDir((root) => {
    const extracted = windowsBundle(root)
    const outDir = path.join(root, "out")
    installBundle(extracted, outDir, "win32-x64")
    assert.deepEqual(fs.readdirSync(outDir).sort(), ["geoip", "geoip6", "licenses", "tor.exe"])
    assert.deepEqual(fs.readdirSync(path.join(outDir, "licenses")).sort(), [
      "libevent.txt",
      "openssl.txt",
      "tor.txt",
      "zlib.txt",
    ])
    assert.deepEqual(
      bundleFiles("win32").filter((file) => !fs.existsSync(path.join(outDir, file))),
      [],
    )
    assert.throws(() => installBundle(extracted, outDir, "linux-x64"), /Bundle has no tor\/tor/)
  })
})

test("opens up every file copied from tor/", { skip: process.platform === "win32" }, () => {
  withDir((root) => {
    const extracted = windowsBundle(root)
    fs.renameSync(path.join(extracted, "tor", "tor.exe"), path.join(extracted, "tor", "tor"))
    for (const name of ["libevent-2.1.so.7", "libssl.so.3", "libcrypto.so.3", "libextra.so"]) {
      fs.writeFileSync(path.join(extracted, "tor", name), "", { mode: 0o700 })
    }
    const outDir = path.join(root, "out")
    installBundle(extracted, outDir, "linux-x64")
    assert.equal(fs.statSync(path.join(outDir, "libextra.so")).mode & 0o777, 0o755)
    assert.equal(fs.statSync(path.join(outDir, "licenses", "tor.txt")).mode & 0o777, 0o644)
  })
})

test("refuses a bundle without a license or a platform library", () => {
  withDir((root) => {
    const extracted = windowsBundle(root)
    fs.rmSync(path.join(extracted, "docs", "zlib.txt"))
    assert.throws(
      () => installBundle(extracted, path.join(root, "out"), "win32-x64"),
      /Bundle has no docs\/zlib\.txt/,
    )
    fs.renameSync(path.join(extracted, "tor", "tor.exe"), path.join(extracted, "tor", "tor"))
    assert.throws(
      () => installBundle(extracted, path.join(root, "out"), "linux-x64"),
      /Bundle has no tor\/libevent-2\.1\.so\.7/,
    )
  })
})

// Answers every request with `respond`, over TLS with a throwaway certificate.
async function withHttpsServer(respond, body) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-fetch-tor-tls-"))
  const tls = loadOrCreateCertificate({
    hostname: "localhost",
    certificateDays: 1,
    tlsDirectory: root,
  })
  const server = https.createServer({ key: tls.keyPem, cert: tls.certPem }, respond)
  const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"
  try {
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    await body(`https://127.0.0.1:${server.address().port}`, path.join(root, "out"))
  } finally {
    if (previous === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test("download follows https redirects and refuses others", async () => {
  await withHttpsServer(
    (req, res) => {
      const location = {
        "/moved": "/bundle",
        "/insecure": "http://127.0.0.1:1/bundle",
        "/broken": "http://[::1",
      }[req.url]
      if (location) {
        res.writeHead(302, { Location: location })
        res.end()
      } else {
        res.end("bundle")
      }
    },
    async (origin, destination) => {
      await download(`${origin}/moved`, destination)
      assert.equal(fs.readFileSync(destination, "utf8"), "bundle")
      await assert.rejects(download(`${origin}/insecure`, destination), /non-https redirect/)
      await assert.rejects(download(`${origin}/broken`, destination), /bad redirect/)
      await assert.rejects(
        download(`${origin}/moved`, destination, { redirects: 0 }),
        /too many redirects/,
      )
    },
  )
})

test("download gives up on a server that stops sending", async () => {
  await withHttpsServer(
    (req, res) => {
      res.writeHead(200)
      res.write("part")
    },
    async (origin, destination) => {
      await assert.rejects(
        download(`${origin}/bundle`, destination, { idleTimeoutMs: 100 }),
        /no data for 0\.1 s|closed mid-download/,
      )
    },
  )
})

test("fetchTor refuses a placeholder pin before downloading", async () => {
  await assert.rejects(
    fetchTor("linux-x64", { pin: { version: "16.0", sha256: { "linux-x64": "TODO" } } }),
    /not a hex digest/,
  )
})

test("targets default to this machine and expand all", () => {
  assert.deepEqual(targetsFrom([]), [`${process.platform}-${process.arch}`])
  assert.deepEqual(targetsFrom(["all"]), Object.keys(BUNDLE_NAMES))
  assert.deepEqual(targetsFrom(["win32-x64"]), ["win32-x64"])
})
