"use strict"
// With the Chrome installed on this machine: the wallet page, served by the launcher at a hosted
// tier's origin with that tier's headers and Chrome flags, can POST an OHTTP request to a relay
// that answers CORS with `Access-Control-Allow-Origin: *`, and read the answer. The relay stands
// in on loopback HTTP. Runs one headless Chrome.
const assert = require("node:assert/strict")
const fs = require("node:fs")
const http = require("node:http")
const os = require("node:os")
const path = require("node:path")
const { once } = require("node:events")
const {
  buildChromeArguments,
  closeChrome,
  findChrome,
  launchChrome,
  waitForDevtools,
} = require("../src/chrome")
const { createLocalHttpsServer, listenOnLoopback } = require("../src/server")
const { loadOrCreateCertificate } = require("../src/tls")
const { composeLauncherConfig } = require("./compose-config")
const defaults = require("../config/default.json")

const TIMEOUT_MS = 30_000
const REQUEST = [1, 2, 3, 4]
const RESPONSE = Buffer.from([9, 8, 7])

const page = (relayUrl) => `<!doctype html><script>
const relay = ${JSON.stringify(relayUrl)}
// Mirrors the request front-core's createOhttpFetch sends.
fetch(relay, {
  method: "POST",
  headers: { "content-type": "message/ohttp-req" },
  body: new Uint8Array(${JSON.stringify(REQUEST)}),
  credentials: "omit",
  referrerPolicy: "no-referrer",
  redirect: "error",
})
  .then(async (r) => ({ ok: r.ok, type: r.headers.get("content-type"),
    body: [...new Uint8Array(await r.arrayBuffer())].join(",") }))
  .catch((e) => ({ error: String(e) }))
  .then((result) => {
    const report = new URL("/report", relay)
    report.searchParams.set("result", JSON.stringify(result))
    return fetch(report)
  })
</script>`

// A relay answering CORS with `*`, as the payjoin relay does.
function startRelay(onReport) {
  const seen = []
  const relay = http.createServer((request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*")
    const url = new URL(request.url, "http://127.0.0.1")
    if (request.method === "OPTIONS") {
      seen.push({ method: "OPTIONS", origin: request.headers.origin })
      response.writeHead(204, {
        "Access-Control-Allow-Methods": "CONNECT, GET, OPTIONS, POST",
        "Access-Control-Allow-Headers": "Content-Type, Content-Length",
      })
      response.end()
      return
    }
    if (url.pathname === "/report") {
      response.end()
      onReport(JSON.parse(url.searchParams.get("result")))
      return
    }
    const chunks = []
    request.on("data", (chunk) => chunks.push(chunk))
    request.on("end", () => {
      seen.push({
        method: request.method,
        origin: request.headers.origin,
        type: request.headers["content-type"],
        body: [...Buffer.concat(chunks)],
      })
      response.writeHead(200, { "Content-Type": "message/ohttp-res" })
      response.end(RESPONSE)
    })
  })
  return { relay, seen }
}

function within(promise, what) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), TIMEOUT_MS)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

async function main() {
  const chromePath = findChrome()
  if (!chromePath) throw new Error("No Chrome found; set CHROME_PATH.")
  const config = composeLauncherConfig(defaults, {
    pageHostname: "wallet.zk.money",
    passkeyRpId: "auth.zk.money",
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-relay-cors-"))
  let onReport = () => {}
  const report = new Promise((resolve) => (onReport = resolve))
  const { relay, seen } = startRelay(onReport)
  let server
  let chrome
  try {
    const relayPort = await listenOnLoopback(relay, 0)
    const relayUrl = `http://127.0.0.1:${relayPort}/`
    const webRoot = path.join(root, "web")
    fs.mkdirSync(webRoot)
    fs.writeFileSync(path.join(webRoot, "index.html"), page(relayUrl))
    const tls = loadOrCreateCertificate({
      hostname: config.hostname,
      certificateDays: config.certificateDays,
      tlsDirectory: path.join(root, "tls"),
    })
    server = createLocalHttpsServer({
      hostname: config.hostname,
      webRoot,
      certPem: tls.certPem,
      keyPem: tls.keyPem,
      contentSecurityPolicy: config.contentSecurityPolicy,
      spaFallback: config.spaFallback,
      proxies: config.proxies,
    })
    const localPort = await listenOnLoopback(server, 0)
    const args = buildChromeArguments({
      hostname: config.hostname,
      localPort,
      spkiSha256: tls.spkiSha256,
      profilePath: path.join(root, "profile"),
      startPath: config.startPath,
      windowMode: "tab",
      includeTestTypeFlag: config.includeTestTypeFlag,
      devtoolsPipe: true,
    })
    chrome = launchChrome(chromePath, ["--headless=new", ...args])
    await within(waitForDevtools(chrome), "Chrome's DevTools answer")
    const result = await within(report, "the page")

    assert.deepEqual(result, { ok: true, type: "message/ohttp-res", body: RESPONSE.join(",") })
    assert.deepEqual(seen, [
      { method: "OPTIONS", origin: "https://wallet.zk.money" },
      {
        method: "POST",
        origin: "https://wallet.zk.money",
        type: "message/ohttp-req",
        body: REQUEST,
      },
    ])
    console.log(
      `The page at https://wallet.zk.money reached the relay through CORS (${chromePath}).`,
    )
  } finally {
    if (chrome) {
      const exited = once(chrome, "exit")
      await closeChrome(chrome).catch(() => chrome.kill())
      await within(exited, "Chrome to exit").catch(() => chrome.kill("SIGKILL"))
    }
    for (const instance of [server, relay]) {
      if (!instance?.listening) continue
      instance.closeAllConnections()
      await new Promise((resolve) => instance.close(resolve))
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
