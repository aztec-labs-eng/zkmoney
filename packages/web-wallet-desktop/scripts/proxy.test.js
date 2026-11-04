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
const { createIsolatingProxy, createNodeProxy, createTorRoute, torFetch } = require("../src/proxy")
const { createLocalHttpsServer, listenOnLoopback } = require("../src/server")
const { createTorStatus } = require("../src/tor")

function listen(server) {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server.address().port)),
  )
}

const { cert, private: key } = selfsigned.generate([{ name: "commonName", value: "localhost" }], {
  keySize: 2048,
})

// A JSON-RPC upstream that counts TLS connections and their closes, and echoes each body. Path
// /redirect answers 307, /hang never answers, and /hold answers when `release()` is called.
async function startUpstream() {
  const seen = { connections: 0, closed: 0, requests: [] }
  const held = []
  const server = https.createServer({ cert, key }, (request, response) => {
    const chunks = []
    request.on("data", (chunk) => chunks.push(chunk))
    request.on("end", () => {
      const body = Buffer.concat(chunks)
      seen.requests.push({ path: request.url, headers: request.headers, body })
      if (request.url === "/hang") return
      if (request.url === "/redirect") {
        response.writeHead(307, { Location: "https://elsewhere.example.invalid/" })
        response.end()
        return
      }
      const answer = () => {
        response.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": "a=b",
          "Clear-Site-Data": '"*"',
        })
        response.end(body)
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
  const waitFor = async (check) => {
    while (!check()) await new Promise((resolve) => setImmediate(resolve))
  }
  return { url: `https://127.0.0.1:${port}`, seen, server, release, held, waitFor }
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
        const methods = [...buffer.subarray(2, 2 + buffer[1])]
        buffer = buffer.subarray(2 + buffer[1])
        // A client that offers no username/password gets no-auth, recorded as a null username.
        const auth = methods.includes(2)
        client.write(Buffer.from([5, auth ? 2 : 0]))
        if (!auth) usernames.push(null)
        stage = auth ? "auth" : "request"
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
        // `*.test` names stand for a remote host; they reach the local upstream.
        const target = net.connect(port, host.endsWith(".test") ? "127.0.0.1" : host, () => {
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

async function startProxy(options, create = createIsolatingProxy) {
  const handle = create({ agentOptions: { rejectUnauthorized: false }, ...options })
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

function post(
  port,
  pathname,
  upstream,
  body = '{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}',
  extraHeaders = {},
) {
  const upstreamHeader = pathname.startsWith("/svc/node/")
    ? "X-Obsidion-Node-Upstream"
    : "X-Obsidion-L1-Upstream"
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
          ...extraHeaders,
          ...(upstream === undefined ? {} : { [upstreamHeader]: upstream }),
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

test("each group gets its own SOCKS username and connection; the body passes unchanged", async () => {
  const upstream = await startUpstream()
  const socks = await startSocks()
  const port = await startProxy({ socksPort: socks.port, password: "launch-secret" })
  const body = '[{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber"}]'
  const target = `${upstream.url}/v2/key?x=1`
  const [first] = await Promise.all([
    post(port, "/svc/l1/withdrawal:wdraw_1", target, body),
    post(port, "/svc/l1/account", target),
  ])
  await post(port, "/svc/l1/withdrawal:wdraw_1", target)
  assert.equal(first.body, body)
  assert.equal(first.headers["cache-control"], "no-store")
  assert.equal(first.headers["content-type"], "application/json")
  assert.equal(first.headers["set-cookie"], undefined)
  assert.equal(first.headers["clear-site-data"], undefined)
  assert.deepEqual(socks.usernames.sort(), ["account", "withdrawal:wdraw_1"])
  assert.equal(upstream.seen.connections, 2)
  assert.equal(upstream.seen.requests[0].path, "/v2/key?x=1")
  assert.equal(upstream.seen.requests[0].headers["x-obsidion-l1-upstream"], undefined)
})

test("refuses a bad group or upstream", async () => {
  const port = await startProxy({ socksPort: 1 })
  const upstreams = [undefined, "wss://rpc.example.invalid", "http://rpc.example.invalid"]
  for (const upstream of [...upstreams, "/relative", "https://user:pass@rpc.example.invalid"]) {
    assert.equal((await post(port, "/svc/l1/shared", upstream)).status, 400, String(upstream))
  }
  for (const group of ["", "Shared", "deposit:", "deposit:0x%2F", "a:b:c", `d:${"x".repeat(81)}`]) {
    const response = await post(port, `/svc/l1/${group}`, "https://rpc.example.invalid")
    assert.equal(response.status, 400, group)
  }
  // `default` without a launcher upstream.
  assert.equal((await post(port, "/svc/l1/shared", "default")).status, 502)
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

test("evicts the least recently used group past the bound", async () => {
  const upstream = await startUpstream()
  const port = await startProxy({ maxAgents: 2 })
  for (const group of ["a", "b", "a", "c", "a"]) {
    await post(port, `/svc/l1/${group}`, upstream.url)
  }
  // a stays pooled across the run; b and c each dial once.
  assert.equal(upstream.seen.connections, 3)
})

test("eviction closes an idle group's socket and lets an in-flight request finish", async () => {
  const upstream = await startUpstream()
  const port = await startProxy({ maxAgents: 1 })
  await post(port, "/svc/l1/a", upstream.url)
  // b evicts the idle a: its pooled socket closes.
  const held = post(port, "/svc/l1/b", `${upstream.url}/hold`)
  await upstream.waitFor(() => upstream.seen.closed === 1 && upstream.held.length === 1)
  // c evicts b while b's request is in flight.
  await post(port, "/svc/l1/c", upstream.url)
  assert.equal(upstream.seen.closed, 1)
  upstream.release()
  assert.equal((await held).status, 200)
  // b's agent closes once its last request ends.
  await upstream.waitFor(() => upstream.seen.closed === 2)
})

test("refuses an upstream redirect", async () => {
  const upstream = await startUpstream()
  const port = await startProxy({})
  const response = await post(port, "/svc/l1/shared", `${upstream.url}/redirect`)
  assert.equal(response.status, 502)
  assert.equal(response.headers.location, undefined)
})

test("refuses a body over the cap", async () => {
  const upstream = await startUpstream()
  const port = await startProxy({ bodyLimit: 16 })
  const response = await post(port, "/svc/l1/shared", upstream.url, "x".repeat(17))
  assert.equal(response.status, 413)
  assert.equal(upstream.seen.requests.length, 0)
})

test("gives up at the deadline", async () => {
  const upstream = await startUpstream()
  const port = await startProxy({ deadlineMs: 50 })
  assert.equal((await post(port, "/svc/l1/shared", `${upstream.url}/hang`)).status, 504)
})

test("fails closed while Tor is down, across an exit and a restart", async () => {
  const upstream = await startUpstream()
  const socks = await startSocks()
  let running = true
  const status = createTorStatus({ enabled: true, running: () => running })
  const port = await startProxy({ socksPort: socks.port, torUp: status.up })
  const send = async () => (await post(port, "/svc/l1/shared", upstream.url)).status

  const refused = await post(port, "/svc/l1/shared", upstream.url)
  assert.equal(refused.status, 503)
  assert.equal(refused.headers["cache-control"], "no-store")
  assert.equal(upstream.seen.requests.length, 0)
  assert.deepEqual(socks.usernames, [])
  status.connected()
  assert.equal(await send(), 200)
  running = false
  status.restarting()
  assert.equal(await send(), 503)
  running = true
  assert.equal(await send(), 503)
  status.connected()
  assert.equal(await send(), 200)
  assert.equal(status.state(), "connected")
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

// The upstream under a remote-looking name, which only the fake SOCKS server resolves.
const remote = (upstream) => upstream.url.replace("127.0.0.1", "upstream.test")

test("with Tor on, a configured proxy dials the SOCKS port with no username, and answers 503 while Tor is down", async () => {
  const upstream = await startUpstream()
  const socks = await startSocks()
  let up = true
  const torRoute = createTorRoute({
    socksPort: socks.port,
    torUp: () => up,
    agentOptions: { rejectUnauthorized: false },
  })
  after(() => torRoute.destroy())
  const webRoot = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-tor-route-"))
  after(() => fs.rmSync(webRoot, { recursive: true, force: true }))
  const server = createLocalHttpsServer({
    hostname: "localhost",
    webRoot,
    certPem: cert,
    keyPem: key,
    proxies: { "/svc/predicate": remote(upstream) },
    torRoute,
  })
  const port = await listenOnLoopback(server)
  after(() => {
    server.closeAllConnections()
    server.close()
  })
  const send = () =>
    new Promise((resolve, reject) => {
      const request = https.request(
        {
          host: "127.0.0.1",
          port,
          path: "/svc/predicate/check",
          method: "POST",
          rejectUnauthorized: false,
          agent: false,
          headers: { Host: "localhost" },
        },
        (response) => {
          response.resume()
          resolve(response.statusCode)
        },
      )
      request.on("error", reject)
      request.end('{"address":"0xa1"}')
    })

  assert.equal(await send(), 200)
  assert.deepEqual(socks.usernames, [null])
  assert.equal(upstream.seen.requests.at(-1).path, "/check")

  up = false
  const before = upstream.seen.requests.length
  assert.equal(await send(), 503)
  assert.equal(upstream.seen.requests.length, before)
})

test("with Tor on, the profile probe's fetch goes through the SOCKS port and is refused while Tor is down", async () => {
  const upstream = await startUpstream()
  const socks = await startSocks()
  let up = true
  const torRoute = createTorRoute({
    socksPort: socks.port,
    torUp: () => up,
    agentOptions: { rejectUnauthorized: false },
  })
  after(() => torRoute.destroy())
  const fetchTor = torFetch(torRoute)

  const response = await fetchTor(`${remote(upstream)}/profile.json`, {
    headers: { accept: "application/json" },
  })
  assert.equal(response.status, 200)
  assert.deepEqual(socks.usernames, [null])

  up = false
  await assert.rejects(fetchTor(`${remote(upstream)}/profile.json`), /Tor is not connected/)
  assert.deepEqual(socks.usernames, [null])
})

test("with Tor off there is no route, and a loopback http target is dialed directly", () => {
  assert.equal(createTorRoute({ socksPort: null, torUp: () => true }), null)
  const torRoute = createTorRoute({ socksPort: 9, torUp: () => true })
  assert.equal(torRoute.agentFor(new URL("http://localhost:5060")), undefined)
  assert.equal(torRoute.agentFor(new URL("https://127.0.0.1:8443")), undefined)
  assert.ok(torRoute.agentFor(new URL("https://wallet.zk.money")))
  assert.ok(torRoute.agentFor(new URL("http://enclave.example")))
  torRoute.destroy()
})

test("the probe's fetch over Tor follows https redirects only, at most three, and caps the body", async () => {
  const hops = []
  const server = https.createServer({ cert, key }, (request, response) => {
    hops.push(request.url)
    const n = Number(request.url.slice(1))
    if (request.url === "/plain") {
      response.writeHead(302, { Location: "http://upstream.test/x" })
      response.end()
    } else if (request.url === "/big") {
      response.end("x".repeat(64))
    } else if (n < 10) {
      response.writeHead(302, { Location: `/${n + 1}` })
      response.end()
    } else {
      response.end("{}")
    }
  })
  const upstreamPort = await listen(server)
  after(() => {
    server.closeAllConnections()
    server.close()
  })
  const socks = await startSocks()
  const torRoute = createTorRoute({
    socksPort: socks.port,
    torUp: () => true,
    agentOptions: { rejectUnauthorized: false },
  })
  after(() => torRoute.destroy())
  const origin = `https://upstream.test:${upstreamPort}`
  const fetchTor = torFetch(torRoute, { bodyLimit: 32 })

  assert.equal((await fetchTor(`${origin}/7`)).status, 200)
  assert.deepEqual(hops, ["/7", "/8", "/9", "/10"])
  await assert.rejects(fetchTor(`${origin}/1`), /too many redirects/)
  await assert.rejects(fetchTor(`${origin}/plain`), /redirected off https/)
  await assert.rejects(fetchTor(`${origin}/big`), /too large/)
  assert.ok(socks.usernames.every((name) => name === null))
})

test("/svc/node gives each node group its own SOCKS username and connection", async () => {
  const upstream = await startUpstream()
  const socks = await startSocks()
  const port = await startProxy({ socksPort: socks.port, password: "p" }, createNodeProxy)
  const groups = ["tx:0xab12", "leaf:note-hash:3", "leaf:nullifier:3", `tags:${"f".repeat(40)}`]
  const responses = await Promise.all(
    groups.map((group) =>
      post(port, `/svc/node/${group}`, `${upstream.url}/node`, "{}", { "X-Api-Key": "k" }),
    ),
  )
  assert.deepEqual(
    responses.map((r) => r.status),
    [200, 200, 200, 200],
  )
  assert.deepEqual(socks.usernames.sort(), [...groups].sort())
  assert.equal(upstream.seen.connections, 4)
  const [seen] = upstream.seen.requests
  assert.equal(seen.path, "/node")
  assert.equal(seen.headers["x-api-key"], "k")
  assert.equal(seen.headers["x-obsidion-node-upstream"], undefined)
})

test("/svc/node fails closed, refuses bad groups and upstreams, and leaves /svc/l1 alone", async () => {
  const port = await startProxy({ socksPort: 1, torUp: () => false }, createNodeProxy)
  assert.equal((await post(port, "/svc/node/shared", "https://node.example.invalid")).status, 503)
  for (const group of ["", "Shared", "leaf:a:b:c", `tx:${"x".repeat(81)}`]) {
    const response = await post(port, `/svc/node/${group}`, "https://node.example.invalid")
    assert.equal(response.status, 400, group)
  }
  assert.equal((await post(port, "/svc/node/shared", "http://node.example.invalid")).status, 400)
  assert.equal((await post(port, "/svc/node/shared", "default")).status, 502)
  assert.equal((await post(port, "/svc/l1/shared", "https://rpc.example.invalid")).status, 404)
})

test("the local server routes /svc/node/ to the node proxy, from the wallet alone", async () => {
  const webRoot = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-node-route-"))
  after(() => fs.rmSync(webRoot, { recursive: true, force: true }))
  const taken = []
  const take = (name) => (request, response, pathname) => {
    taken.push(`${name} ${pathname}`)
    response.writeHead(204)
    response.end()
    return true
  }
  const server = createLocalHttpsServer({
    hostname: "localhost",
    webRoot,
    certPem: cert,
    keyPem: key,
    proxies: { "/svc": "http://127.0.0.1:1" },
    l1Proxy: take("l1"),
    nodeProxy: take("node"),
  })
  const port = await listenOnLoopback(server)
  after(() => server.close())
  const send = (pathname, headers) =>
    new Promise((resolve, reject) => {
      const request = https.request(
        {
          host: "127.0.0.1",
          port,
          path: pathname,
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

  assert.equal(await send("/svc/node/leaf:nullifier:1", { "Sec-Fetch-Site": "same-origin" }), 204)
  assert.equal(await send("/svc/node/shared", { "Sec-Fetch-Site": "cross-site" }), 403)
  assert.equal(await send("/svc/l1/shared", { "Sec-Fetch-Site": "same-origin" }), 204)
  assert.deepEqual(taken, ["node /svc/node/leaf:nullifier:1", "l1 /svc/l1/shared"])
})
