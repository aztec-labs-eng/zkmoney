"use strict"
const assert = require("node:assert/strict")
const fs = require("node:fs")
const http = require("node:http")
const https = require("node:https")
const os = require("node:os")
const path = require("node:path")
const { test } = require("node:test")
const { buildChromeArguments } = require("../src/chrome")
const { createLocalHttpsServer, listenOnLoopback } = require("../src/server")
const { loadOrCreateCertificate } = require("../src/tls")

test("Desktop serves a restricted passkey origin alongside the wallet", async (t) => {
  const hostname = "wallet.zk.money"
  const passkeyHostname = "auth.zk.money"
  const documentPath = "/.well-known/webauthn"
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-passkey-host-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, "index.html"), "Wallet fixture")
  const tls = loadOrCreateCertificate({
    hostname,
    passkeyHostname,
    certificateDays: 1,
    tlsDirectory: root,
  })
  const upstream = http.createServer((_, res) => res.end("Predicate fixture"))
  t.after(() => new Promise((resolve) => upstream.close(resolve)))
  const upstreamPort = await listenOnLoopback(upstream)
  const server = createLocalHttpsServer({
    hostname,
    passkeyHostname,
    webRoot: root,
    ...tls,
    settings: { state: () => ({}) },
    l1Submit: {},
    proxies: { "/svc/predicate": `http://127.0.0.1:${upstreamPort}` },
  })
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const port = await listenOnLoopback(server)

  const args = buildChromeArguments({
    hostname,
    passkeyHostname,
    localPort: port,
    spkiSha256: tls.spkiSha256,
    profilePath: root,
    startPath: "/",
  })
  const rules = args.find((arg) => arg.startsWith("--host-resolver-rules="))
  for (const host of [hostname, passkeyHostname]) {
    assert.ok(rules.includes(`MAP ${host}:443 127.0.0.1:${port}`))
  }

  const request = (method, pathname) =>
    new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: "127.0.0.1",
          servername: passkeyHostname,
          port,
          method,
          path: pathname,
          headers: { Host: passkeyHostname },
          ca: tls.certPem,
        },
        (res) => {
          let body = ""
          res.setEncoding("utf8")
          res.on("data", (chunk) => (body += chunk))
          res.on("error", reject)
          res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }))
        },
      )
      req.on("error", reject)
      req.end()
    })

  const document = await request("GET", documentPath)
  assert.equal(document.status, 200)
  assert.match(document.headers["content-type"], /^application\/json\b/)
  assert.deepEqual(JSON.parse(document.body), { origins: ["https://wallet.zk.money"] })

  for (const [method, pathname] of [
    ["GET", "/"],
    ["GET", "/desktop-settings"],
    ["POST", "/desktop/l1-submit"],
    ["GET", "/svc/predicate"],
    ["POST", documentPath],
  ]) {
    assert.equal((await request(method, pathname)).status, 404, `${method} ${pathname}`)
  }
})
