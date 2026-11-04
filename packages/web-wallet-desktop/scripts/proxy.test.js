"use strict"
const { test, after } = require("node:test")
const assert = require("node:assert/strict")
const http = require("node:http")
const https = require("node:https")
const net = require("node:net")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const selfsigned = require("selfsigned")
const { createIsolatingProxy } = require("../src/proxy")
const { createLocalHttpsServer, listenOnLoopback } = require("../src/server")

function listen(server) {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server.address().port)),
  )
}

const { cert, private: key } = selfsigned.generate([{ name: "commonName", value: "localhost" }], {
  keySize: 2048,
})

// A JSON-RPC upstream that counts TLS connections and echoes each body.
async function startUpstream() {
  const seen = { connections: 0, requests: [] }
  const server = https.createServer({ cert, key }, (request, response) => {
    const chunks = []
    request.on("data", (chunk) => chunks.push(chunk))
    request.on("end", () => {
      seen.requests.push({
        path: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks),
      })
      response.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": "a=b" })
      response.end(Buffer.concat(chunks))
    })
  })
  server.on("secureConnection", () => seen.connections++)
  const port = await listen(server)
  after(() => server.close())
  return { url: `https://127.0.0.1:${port}`, seen, server }
}

// A SOCKS5 server that requires username/password auth, records each connection's username and
// connects to the requested destination.
async function startSocks() {
  const usernames = []
  const server = net.createServer((client) => {
    let buffer = Buffer.alloc(0)
    let stage = "greeting"
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      if (stage === "greeting" && buffer.length >= 2 && buffer.length >= 2 + buffer[1]) {
        buffer = buffer.subarray(2 + buffer[1])
        client.write(Buffer.from([5, 2]))
        stage = "auth"
      }
      if (stage === "auth" && buffer.length >= 2) {
        const ulen = buffer[1]
        if (buffer.length < 3 + ulen) return
        const plen = buffer[2 + ulen]
        if (buffer.length < 3 + ulen + plen) return
        usernames.push(buffer.subarray(2, 2 + ulen).toString())
        buffer = buffer.subarray(3 + ulen + plen)
        client.write(Buffer.from([1, 0]))
        stage = "request"
      }
      if (stage === "request" && buffer.length >= 5) {
        const atyp = buffer[3]
        const addrLength = atyp === 1 ? 4 : atyp === 4 ? 16 : 1 + buffer[4]
        if (buffer.length < 4 + addrLength + 2) return
        const addr = buffer.subarray(4, 4 + addrLength)
        const host = atyp === 1 ? [...addr].join(".") : addr.subarray(1).toString()
        const port = buffer.readUInt16BE(4 + addrLength)
        const rest = buffer.subarray(4 + addrLength + 2)
        stage = "open"
        client.off("data", onData)
        const target = net.connect(port, host, () => {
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
  return { port, usernames }
}

async function startProxy(options) {
  const handle = createIsolatingProxy({ agentOptions: { rejectUnauthorized: false }, ...options })
  const server = http.createServer((request, response) => {
    if (!handle(request, response, new URL(request.url, "http://local").pathname)) {
      response.writeHead(404)
      response.end()
    }
  })
  const port = await listen(server)
  after(() => {
    handle.destroy()
    server.close()
  })
  return port
}

function post(port, pathname, upstream, body = '{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}') {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method: "POST",
        agent: false,
        headers: {
          "Content-Type": "application/json",
          ...(upstream === undefined ? {} : { "X-Obsidion-L1-Upstream": upstream }),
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

test("two groups go out over two SOCKS connections with their own usernames", async () => {
  const upstream = await startUpstream()
  const socks = await startSocks()
  const port = await startProxy({ socksPort: socks.port, password: "launch-secret" })
  const [a, b] = await Promise.all([
    post(port, "/svc/l1/deposit:0xabc", `${upstream.url}/v2/key`),
    post(port, "/svc/l1/account", `${upstream.url}/v2/key`),
  ])
  assert.equal(a.status, 200)
  assert.equal(b.status, 200)
  assert.deepEqual(socks.usernames.sort(), ["account", "deposit:0xabc"])
  assert.equal(upstream.seen.connections, 2)
})

test("one group reuses its connection, and the body and path pass through unchanged", async () => {
  const upstream = await startUpstream()
  const socks = await startSocks()
  const port = await startProxy({ socksPort: socks.port, password: "launch-secret" })
  const body = '[{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber"}]'
  const first = await post(port, "/svc/l1/withdrawal:wdraw_1", `${upstream.url}/v2/key?x=1`, body)
  await post(port, "/svc/l1/withdrawal:wdraw_1", `${upstream.url}/v2/key?x=1`, body)
  assert.equal(first.body, body)
  assert.equal(first.headers["cache-control"], "no-store")
  assert.equal(first.headers["set-cookie"], undefined)
  assert.deepEqual(socks.usernames, ["withdrawal:wdraw_1"])
  assert.equal(upstream.seen.connections, 1)
  assert.equal(upstream.seen.requests[0].path, "/v2/key?x=1")
  assert.equal(upstream.seen.requests[0].headers["x-obsidion-l1-upstream"], undefined)
})

test("refuses every request while Tor is down", async () => {
  const upstream = await startUpstream()
  const socks = await startSocks()
  const port = await startProxy({ socksPort: socks.port, torUp: () => false })
  const response = await post(port, "/svc/l1/shared", upstream.url)
  assert.equal(response.status, 503)
  assert.equal(response.headers["cache-control"], "no-store")
  assert.deepEqual(socks.usernames, [])
  assert.equal(upstream.seen.requests.length, 0)
})

test("refuses a bad upstream header", async () => {
  const port = await startProxy({ socksPort: 1 })
  for (const upstream of [
    undefined,
    "",
    "wss://rpc.example.invalid",
    "http://rpc.example.invalid",
    "/relative",
    "https://user:pass@rpc.example.invalid",
  ]) {
    assert.equal((await post(port, "/svc/l1/shared", upstream)).status, 400, String(upstream))
  }
})

test("refuses a bad group", async () => {
  const port = await startProxy({ socksPort: 1 })
  for (const group of ["", "Shared", "deposit:", "deposit:0x%2F", "a:b:c", `d:${"x".repeat(81)}`]) {
    const response = await post(port, `/svc/l1/${group}`, "https://rpc.example.invalid")
    assert.equal(response.status, 400, group)
  }
})

test("`default` reaches the launcher's upstream; with Tor off each group still dials alone", async () => {
  const upstream = await startUpstream()
  const port = await startProxy({ defaultUpstream: `${upstream.url}/v2/baked` })
  await Promise.all([
    post(port, "/svc/l1/deposit:0xabc", "default"),
    post(port, "/svc/l1/deposit:0xdef", "default"),
  ])
  assert.equal(upstream.seen.connections, 2)
  assert.deepEqual(
    upstream.seen.requests.map((r) => r.path),
    ["/v2/baked", "/v2/baked"],
  )
})

test("`default` without a launcher upstream fails", async () => {
  const port = await startProxy({})
  assert.equal((await post(port, "/svc/l1/shared", "default")).status, 502)
})

test("evicts the least recently used group past the bound", async () => {
  const upstream = await startUpstream()
  const port = await startProxy({ maxAgents: 2 })
  for (const group of ["a", "b", "a", "c", "a"]) {
    await post(port, `/svc/l1/${group}`, upstream.url)
  }
  // a stays pooled across the run; b and c each dial once.
  assert.equal(upstream.seen.connections, 3)
})

test("the local server routes /svc/l1/ ahead of the plain proxies, from the wallet alone", async () => {
  const webRoot = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-l1-route-"))
  after(() => fs.rmSync(webRoot, { recursive: true, force: true }))
  const taken = []
  const server = createLocalHttpsServer({
    hostname: "localhost",
    webRoot,
    certPem: cert,
    keyPem: key,
    proxies: { "/svc": "http://127.0.0.1:1" },
    l1Proxy: (request, response, pathname) => {
      taken.push(pathname)
      response.writeHead(204)
      response.end()
      return true
    },
  })
  const port = await listenOnLoopback(server)
  after(() => server.close())
  const send = (headers) =>
    new Promise((resolve, reject) => {
      const request = https.request(
        {
          host: "127.0.0.1",
          port,
          path: "/svc/l1/shared",
          method: "POST",
          rejectUnauthorized: false,
          agent: false,
          headers: { Host: "localhost", ...headers },
        },
        (response) => {
          response.resume()
          resolve(response.statusCode)
        },
      )
      request.on("error", reject)
      request.end("{}")
    })

  assert.equal(await send({ "Sec-Fetch-Site": "same-origin" }), 204)
  assert.equal(await send({ "Sec-Fetch-Site": "cross-site" }), 403)
  assert.deepEqual(taken, ["/svc/l1/shared"])
})
