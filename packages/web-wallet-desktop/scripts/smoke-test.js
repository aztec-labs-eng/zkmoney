"use strict"

const assert = require("node:assert/strict")
const fs = require("node:fs")
const http = require("node:http")
const https = require("node:https")
const os = require("node:os")
const path = require("node:path")
const { buildChromeArguments, findChrome } = require("../src/chrome")
const { loadConfig, validateHostname, validateProxies } = require("../src/config")
const { upstreamPathFor } = require("../src/proxy")
const { createLocalHttpsServer, listenOnLoopback, resolveRequestPath } = require("../src/server")
const { loadOrCreateCertificate, certificateMatchesHostname } = require("../src/tls")

function request(port, servername, pathname, { method = "GET", body } = {}) {
  return new Promise((resolve, reject) => {
    const clientRequest = https.request(
      {
        hostname: "127.0.0.1",
        port,
        path: pathname,
        method,
        servername,
        rejectUnauthorized: false,
        headers: body ? { "Content-Type": "application/json" } : {},
      },
      (response) => {
        const chunks = []
        response.on("data", (chunk) => chunks.push(chunk))
        response.on("end", () => {
          resolve({
            statusCode: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          })
        })
      },
    )
    clientRequest.on("error", reject)
    if (body) {
      clientRequest.write(body)
    }
    clientRequest.end()
  })
}

function startFakeUpstream() {
  return new Promise((resolve) => {
    const seen = []
    const upstream = http.createServer((req, res) => {
      const chunks = []
      req.on("data", (chunk) => chunks.push(chunk))
      req.on("end", () => {
        seen.push({
          method: req.method,
          url: req.url,
          host: req.headers.host,
          body: Buffer.concat(chunks).toString("utf8"),
        })
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
      })
    })
    upstream.listen(0, "127.0.0.1", () => {
      resolve({ upstream, port: upstream.address().port, seen })
    })
  })
}

function makeFixtureWebRoot(baseDirectory) {
  const webRoot = path.join(baseDirectory, "web")
  fs.mkdirSync(path.join(webRoot, "assets"), { recursive: true })
  fs.writeFileSync(path.join(webRoot, "index.html"), "<!doctype html><title>fixture wallet</title>")
  fs.writeFileSync(path.join(webRoot, "assets", "app.js"), "console.log('fixture')")
  fs.writeFileSync(
    path.join(webRoot, "assets", "sqlite3.wasm"),
    Buffer.from([0x00, 0x61, 0x73, 0x6d]),
  )
  return webRoot
}

async function main() {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "web-wallet-desktop-smoke-"))
  const hostname = "zkmoney-web-wallet.vercel.app"

  try {
    // config
    assert.equal(validateHostname(hostname), hostname)
    assert.equal(validateHostname("LOCALHOST"), "localhost")
    assert.throws(() => validateHostname("not a hostname"))

    // the committed default config is the coherent sandbox pairing
    const committed = loadConfig(path.resolve(__dirname, ".."))
    assert.equal(committed.hostname, "localhost")
    assert.equal(committed.localPort, 5173)
    assert.ok(committed.proxies["/svc/enclave"])
    assert.ok(committed.proxies["/svc/account"])
    assert.throws(() => validateProxies({ "svc/enclave": "http://127.0.0.1" }))
    assert.throws(() => validateProxies({ "/svc/enclave/": "http://127.0.0.1" }))
    assert.throws(() => validateProxies({ "/svc/enclave": "ftp://127.0.0.1" }))
    assert.deepEqual(validateProxies({ "/svc/enclave": "http://127.0.0.1:1234" }), {
      "/svc/enclave": "http://127.0.0.1:1234",
    })

    // proxy path rewrite parity with vite's `path.replace(prefix, "") || "/"`
    const target = new URL("http://upstream.example")
    assert.equal(upstreamPathFor("/svc/enclave/rpc", "/svc/enclave", target), "/rpc")
    assert.equal(upstreamPathFor("/svc/enclave", "/svc/enclave", target), "/")
    assert.equal(
      upstreamPathFor("/svc/enclave/rpc", "/svc/enclave", new URL("http://upstream.example/base/")),
      "/base/rpc",
    )

    // static path resolution
    const webRoot = makeFixtureWebRoot(temporaryDirectory)
    assert.equal(resolveRequestPath(webRoot, "/index.html"), path.join(webRoot, "index.html"))
    assert.equal(resolveRequestPath(webRoot, "/../../etc/passwd"), null)

    // tls: generation, SPKI, hostname-mismatch regeneration
    const tlsDirectory = path.join(temporaryDirectory, "tls")
    const tls = loadOrCreateCertificate({ hostname, certificateDays: 2, tlsDirectory })
    assert.ok(tls.spkiSha256.length > 30)
    assert.ok(certificateMatchesHostname(tls.certPem, hostname))
    assert.ok(!certificateMatchesHostname(tls.certPem, "other.example"))
    const regenerated = loadOrCreateCertificate({
      hostname: "wallet.zk.money",
      certificateDays: 2,
      tlsDirectory,
    })
    assert.ok(certificateMatchesHostname(regenerated.certPem, "wallet.zk.money"))

    // server
    const fake = await startFakeUpstream()
    const server = createLocalHttpsServer({
      hostname,
      webRoot,
      certPem: tls.certPem,
      keyPem: tls.keyPem,
      contentSecurityPolicy: null,
      spaFallback: true,
      proxies: { "/svc/enclave": `http://127.0.0.1:${fake.port}` },
    })
    const port = await listenOnLoopback(server)

    // index: 200 + crossOriginIsolated header pair, no CSP by default
    const index = await request(port, hostname, "/")
    assert.equal(index.statusCode, 200)
    assert.match(index.body, /fixture wallet/)
    assert.equal(index.headers["cross-origin-opener-policy"], "same-origin")
    assert.equal(index.headers["cross-origin-embedder-policy"], "require-corp")
    assert.equal(index.headers["content-security-policy"], undefined)

    // wasm MIME + HEAD/GET header parity
    const wasm = await request(port, hostname, "/assets/sqlite3.wasm")
    assert.equal(wasm.statusCode, 200)
    assert.equal(wasm.headers["content-type"], "application/wasm")
    const wasmHead = await request(port, hostname, "/assets/sqlite3.wasm", { method: "HEAD" })
    assert.equal(wasmHead.statusCode, 200)
    for (const header of [
      "content-type",
      "content-length",
      "cross-origin-opener-policy",
      "cross-origin-embedder-policy",
    ]) {
      assert.equal(wasmHead.headers[header], wasm.headers[header], `HEAD/GET mismatch on ${header}`)
    }

    // missing asset: hard 404, never index.html
    const missingAsset = await request(port, hostname, "/assets/does-not-exist.wasm")
    assert.equal(missingAsset.statusCode, 404)
    assert.doesNotMatch(missingAsset.body, /fixture wallet/)
    const missingExtensioned = await request(port, hostname, "/deep/route/file.wasm")
    assert.equal(missingExtensioned.statusCode, 404)

    // SPA fallback for client-side routes (incl. the X OAuth callback)
    const callback = await request(port, hostname, "/auth/x/callback?code=abc")
    assert.equal(callback.statusCode, 200)
    assert.match(callback.body, /fixture wallet/)
    const nested = await request(port, hostname, "/contacts/someone/send")
    assert.equal(nested.statusCode, 200)
    assert.match(nested.body, /fixture wallet/)

    // non-proxied POST is refused
    const post = await request(port, hostname, "/", { method: "POST", body: "{}" })
    assert.equal(post.statusCode, 405)

    // proxy: prefix strip, root preservation, host rewrite, POST body round-trip
    const rpc = await request(port, hostname, "/svc/enclave/rpc", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", method: "ping" }),
    })
    assert.equal(rpc.statusCode, 200)
    assert.equal(JSON.parse(rpc.body).ok, true)
    const bare = await request(port, hostname, "/svc/enclave", { method: "POST", body: "{}" })
    assert.equal(bare.statusCode, 200)
    assert.deepEqual(
      fake.seen.map((r) => r.url),
      ["/rpc", "/"],
    )
    assert.equal(fake.seen[0].method, "POST")
    assert.equal(fake.seen[0].host, `127.0.0.1:${fake.port}`)
    assert.equal(JSON.parse(fake.seen[0].body).method, "ping")

    // chrome
    const args = buildChromeArguments({
      hostname,
      localPort: port,
      spkiSha256: tls.spkiSha256,
      profilePath: "/tmp/profile path",
      startPath: "/",
      windowMode: "app",
      includeTestTypeFlag: true,
    })
    assert.ok(args.some((value) => value.includes(`MAP ${hostname}:443 127.0.0.1:${port}`)))
    assert.ok(args.some((value) => value.startsWith("--ignore-certificate-errors-spki-list=")))
    assert.ok(args.includes("--test-type"))
    assert.ok(args.includes(`--app=https://${hostname}/`))

    // localhost (sandbox dev) mode: no resolver mapping, explicit port in the URL,
    // and cert generation accepts the single-label name
    const localArgs = buildChromeArguments({
      hostname: "localhost",
      localPort: port,
      spkiSha256: tls.spkiSha256,
      profilePath: "/tmp/profile path",
      startPath: "/",
      windowMode: "app",
      includeTestTypeFlag: true,
    })
    assert.ok(!localArgs.some((value) => value.startsWith("--host-resolver-rules=")))
    assert.ok(localArgs.includes(`--app=https://localhost:${port}/`))

    // a fixed localPort is honored (localhost mode: the port is part of the origin)
    const fixedServer = createLocalHttpsServer({
      hostname: "localhost",
      webRoot,
      certPem: tls.certPem,
      keyPem: tls.keyPem,
    })
    const fixedPort = await listenOnLoopback(fixedServer, port + 1)
    assert.equal(fixedPort, port + 1)
    await new Promise((resolve) => fixedServer.close(resolve))
    const localTls = loadOrCreateCertificate({
      hostname: "localhost",
      certificateDays: 2,
      tlsDirectory: path.join(temporaryDirectory, "tls-localhost"),
    })
    assert.ok(certificateMatchesHostname(localTls.certPem, "localhost"))

    const found = findChrome()
    assert.ok(found === undefined || typeof found === "string")

    await new Promise((resolve) => server.close(resolve))
    await new Promise((resolve) => fake.upstream.close(resolve))
    console.log("Smoke test passed.")
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
