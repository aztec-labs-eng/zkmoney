"use strict"
// Test fakes for the /svc proxy: a recording SOCKS5 server (fake Tor), an https JSON-RPC
// upstream, and the launcher's local server in front of createServiceProxy.
const { after } = require("node:test")
const fs = require("node:fs")
const https = require("node:https")
const net = require("node:net")
const os = require("node:os")
const path = require("node:path")
const zlib = require("node:zlib")
const selfsigned = require("selfsigned")
const { createServiceProxy } = require("../src/proxy")
const { createLocalHttpsServer, listenOnLoopback } = require("../src/server")

const { cert, private: key } = selfsigned.generate([{ name: "commonName", value: "localhost" }], {
  keySize: 2048,
})

function listen(server) {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server.address().port)),
  )
}

async function waitFor(check) {
  while (!check()) await new Promise((resolve) => setImmediate(resolve))
}

/**
 * An https JSON-RPC upstream. It answers each message with `result: params[0]` (a non-JSON body
 * is echoed) and records every request with the port it came from. Path /redirect answers 307 to
 * plain http, /hop/<n> redirects to /hop/<n-1> down to 0, /hang never answers, /big answers 1 KB,
 * /cut sends part of an answer and resets, and /hold answers when `release()` is called.
 * `refuse(request)` true answers 403.
 */
async function startUpstream({ refuse = () => false } = {}) {
  const seen = { connections: 0, closed: 0, requests: [] }
  const held = []
  const server = https.createServer({ cert, key }, (request, response) => {
    const chunks = []
    request.on("data", (chunk) => chunks.push(chunk))
    request.on("end", () => {
      const body = Buffer.concat(chunks)
      const json = (() => {
        try {
          return JSON.parse(body.toString())
        } catch {
          return undefined
        }
      })()
      seen.requests.push({
        port: request.socket.remotePort,
        path: request.url,
        headers: request.headers,
        json,
      })
      if (request.url === "/hang") return
      if (refuse(request)) {
        response.writeHead(403)
        response.end()
        return
      }
      if (request.url === "/cut") {
        response.writeHead(200, { "Content-Length": 100 })
        response.write("[")
        setImmediate(() => request.socket.destroy())
        return
      }
      if (request.url === "/gzip") {
        response.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip" })
        response.end(zlib.gzipSync(body))
        return
      }
      const hop = /^\/hop\/(\d+)$/.exec(request.url)
      if (request.url === "/redirect" || (hop && hop[1] !== "0")) {
        const location = hop ? `/hop/${hop[1] - 1}` : "http://elsewhere.example.invalid/"
        response.writeHead(307, { Location: location })
        response.end()
        return
      }
      const answerOf = (m) => ({ jsonrpc: "2.0", id: m.id, result: m.params?.[0] ?? null })
      const out =
        request.url === "/big"
          ? "x".repeat(1024)
          : json === undefined
          ? body
          : JSON.stringify(Array.isArray(json) ? json.map(answerOf) : answerOf(json))
      const answer = () => {
        response.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": "a=b" })
        response.end(out)
      }
      if (request.url === "/hold") held.push(answer)
      else answer()
    })
  })
  server.on("secureConnection", (socket) => {
    seen.connections++
    socket.on("close", () => seen.closed++)
  })
  const port = await listen(server)
  after(() => {
    server.closeAllConnections()
    server.close()
  })
  const release = () => held.splice(0).forEach((answer) => answer())
  return { url: `https://127.0.0.1:${port}`, port, seen, release, held }
}

/**
 * Fake Tor: a SOCKS5 server that requires username/password auth and records each connection's
 * credentials, destination and the local port of its relay to the destination.
 */
async function startSocks() {
  const connections = []
  const server = net.createServer((client) => {
    let buffer = Buffer.alloc(0)
    let stage = "greeting"
    // A client that offers no username/password gets no-auth, recorded as a null username.
    const record = { username: null }
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      if (stage === "greeting" && buffer.length >= 2 && buffer.length >= 2 + buffer[1]) {
        const auth = buffer.subarray(2, 2 + buffer[1]).includes(2)
        buffer = buffer.subarray(2 + buffer[1])
        client.write(Buffer.from([5, auth ? 2 : 0]))
        stage = auth ? "auth" : "request"
      }
      if (stage === "auth" && buffer.length >= 2) {
        const ulen = buffer[1]
        if (buffer.length < 3 + ulen) return
        const plen = buffer[2 + ulen]
        if (buffer.length < 3 + ulen + plen) return
        record.username = buffer.subarray(2, 2 + ulen).toString()
        record.password = buffer.subarray(3 + ulen, 3 + ulen + plen).toString()
        buffer = buffer.subarray(3 + ulen + plen)
        client.write(Buffer.from([1, 0]))
        stage = "request"
      }
      if (stage === "request" && buffer.length >= 5) {
        const atyp = buffer[3]
        const addrLength = atyp === 1 ? 4 : atyp === 4 ? 16 : 1 + buffer[4]
        if (buffer.length < 4 + addrLength + 2) return
        const addr = buffer.subarray(4, 4 + addrLength)
        record.host = atyp === 1 ? [...addr].join(".") : addr.subarray(1).toString()
        record.port = buffer.readUInt16BE(4 + addrLength)
        const rest = buffer.subarray(4 + addrLength + 2)
        stage = "open"
        client.off("data", onData)
        // `*.test` names stand for a remote host; they reach the local upstream.
        const host = record.host.endsWith(".test") ? "127.0.0.1" : record.host
        const target = net.connect(record.port, host, () => {
          record.relayPort = target.localPort
          connections.push(record)
          client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]))
          if (rest.length) target.write(rest)
          client.pipe(target).pipe(client)
        })
        target.on("error", () => client.destroy())
        client.on("error", () => target.destroy())
      }
    }
    client.on("data", onData)
  })
  const port = await listen(server)
  after(() => server.close())
  return { port, connections }
}

/** The launcher's local server, serving createServiceProxy(options), `proxies` and `torRoute`. */
async function startLauncher({ proxies = {}, torRoute = null, services = {}, ...options }) {
  const webRoot = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-svc-"))
  const serviceProxy = createServiceProxy({
    agentOptions: { rejectUnauthorized: false },
    services,
    ...options,
  })
  const server = createLocalHttpsServer({
    hostname: "localhost",
    webRoot,
    certPem: cert,
    keyPem: key,
    proxies,
    serviceProxy,
    torRoute,
  })
  const port = await listenOnLoopback(server)
  after(() => {
    serviceProxy.destroy()
    server.closeAllConnections()
    server.close()
    fs.rmSync(webRoot, { recursive: true, force: true })
  })
  return port
}

/** A wallet-page POST to the launcher. */
function post(port, pathname, { upstream, body = "{}", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method: "POST",
        rejectUnauthorized: false,
        agent: false,
        headers: {
          "Host": "localhost",
          "Content-Type": "application/json",
          "Sec-Fetch-Site": "same-origin",
          ...(upstream === undefined ? {} : { "X-Obsidion-L1-Upstream": upstream }),
          ...headers,
        },
      },
      (response) => {
        const chunks = []
        response.on("data", (chunk) => chunks.push(chunk))
        response.on("end", () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks).toString(),
          }),
        )
      },
    )
    request.on("error", reject)
    request.end(body)
  })
}

module.exports = { listen, post, startLauncher, startSocks, startUpstream, waitFor }
