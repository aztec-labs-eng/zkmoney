"use strict"
// Input refusals, routing, agent eviction and the launcher's own Tor route. The privacy properties
// are in privacy.test.js.
const { test, after } = require("node:test")
const assert = require("node:assert/strict")
const http = require("node:http")
const https = require("node:https")
const { L1_SERVICE, createTorRoute, torFetch } = require("../src/proxy")
const {
  cert,
  key,
  listen,
  post,
  startLauncher,
  startSocks,
  startUpstream,
  waitFor,
} = require("./fake-tor")

const l1 = (options = {}) => ({ l1: { ...L1_SERVICE, ...options } })

test("refuses a bad group or upstream, and leaves other /svc paths to the plain proxies", async () => {
  const plain = []
  const target = http.createServer((request, response) => {
    plain.push(request.url)
    response.end()
  })
  const targetPort = await listen(target)
  const port = await startLauncher({
    services: l1(),
    socksPort: 1,
    proxies: { "/svc": `http://127.0.0.1:${targetPort}` },
  })
  const upstreams = [undefined, "wss://rpc.example.invalid", "http://rpc.example.invalid"]
  for (const upstream of [...upstreams, "/relative", "https://user:pass@rpc.example.invalid"]) {
    assert.equal((await post(port, "/svc/l1/shared", { upstream })).status, 400, String(upstream))
  }
  for (const group of ["", "Shared", "deposit:", "deposit:0x%2F", "a:b:c", `d:${"x".repeat(81)}`]) {
    const response = await post(port, `/svc/l1/${group}`, {
      upstream: "https://rpc.example.invalid",
    })
    assert.equal(response.status, 400, group)
  }
  // `default` without a launcher upstream.
  assert.equal((await post(port, "/svc/l1/shared", { upstream: "default" })).status, 502)
  await post(port, "/svc/enclave/rpc")
  await post(port, "/svc/l1")
  assert.deepEqual(plain, ["/enclave/rpc", "/l1"])
  target.close()
})

test("evicts the least recently used group past the bound", async () => {
  const upstream = await startUpstream()
  const port = await startLauncher({ services: l1(), maxAgents: 2 })
  for (const group of ["a", "b", "a", "c", "a"]) {
    await post(port, `/svc/l1/${group}`, { upstream: upstream.url })
  }
  // a stays pooled across the run; b and c each dial once.
  assert.equal(upstream.seen.connections, 3)
})

test("eviction closes an idle group's socket and lets an in-flight request finish", async () => {
  const upstream = await startUpstream()
  const port = await startLauncher({ services: l1(), maxAgents: 1 })
  await post(port, "/svc/l1/a", { upstream: upstream.url })
  // b evicts the idle a: its pooled socket closes.
  const held = post(port, "/svc/l1/b", { upstream: `${upstream.url}/hold` })
  await waitFor(() => upstream.seen.closed === 1 && upstream.held.length === 1)
  // c evicts b while b's request is in flight.
  await post(port, "/svc/l1/c", { upstream: upstream.url })
  assert.equal(upstream.seen.closed, 1)
  upstream.release()
  assert.equal((await held).status, 200)
  // b's agent closes once its last request ends.
  await waitFor(() => upstream.seen.closed === 2)
})

test("a group's agent closes after its idle time or its age, and the next request dials anew", async () => {
  const upstream = await startUpstream()
  const idle = await startLauncher({ services: l1(), idleMs: 50 })
  await post(idle, "/svc/l1/a", { upstream: upstream.url })
  await waitFor(() => upstream.seen.closed === 1)

  const aged = await startLauncher({ services: l1(), maxAgeMs: 150 })
  const start = Date.now()
  while (Date.now() - start < 200) await post(aged, "/svc/l1/a", { upstream: upstream.url })
  await waitFor(() => upstream.seen.closed === 2)
  assert.equal(upstream.seen.connections, 3)
})

test("a body past the cap after an upstream failure answered does not throw", async () => {
  const port = await startLauncher({ services: l1(), bodyLimit: 100 })
  const request = https.request({
    host: "127.0.0.1",
    port,
    path: "/svc/l1/shared",
    method: "POST",
    rejectUnauthorized: false,
    // Kept alive, the server reads the body past its answer.
    agent: new https.Agent({ keepAlive: true }),
    headers: {
      "Host": "localhost",
      "Content-Type": "application/json",
      "Sec-Fetch-Site": "same-origin",
      "Transfer-Encoding": "chunked",
      // Nothing listens there: the upstream fails while the body is still open.
      "X-Obsidion-L1-Upstream": "http://127.0.0.1:1/",
    },
  })
  request.on("error", () => {})
  request.write("[")
  const status = await new Promise((resolve) =>
    request.on("response", (r) => resolve(r.statusCode)),
  )
  assert.equal(status, 502)
  request.end("x".repeat(200))
  await new Promise((resolve) => setTimeout(resolve, 100))
  request.agent.destroy()
})

function torRouteOn(socks, torUp) {
  const torRoute = createTorRoute({
    socksPort: socks.port,
    torUp,
    agentOptions: { rejectUnauthorized: false },
  })
  after(() => torRoute.destroy())
  return torRoute
}

const usernames = (socks) => socks.connections.map((c) => c.username)

// The upstream under a remote-looking name, which only the fake SOCKS server resolves.
const remote = (upstream) => upstream.url.replace("127.0.0.1", "upstream.test")

test("with Tor on, a configured proxy dials the SOCKS port with no username, and answers 503 while Tor is down", async () => {
  const upstream = await startUpstream()
  const socks = await startSocks()
  let up = true
  const port = await startLauncher({
    proxies: { "/svc/predicate": remote(upstream) },
    torRoute: torRouteOn(socks, () => up),
  })
  const send = async () => (await post(port, "/svc/predicate/check")).status

  assert.equal(await send(), 200)
  assert.deepEqual(usernames(socks), [null])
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
  const fetchTor = torFetch(torRouteOn(socks, () => up))

  const response = await fetchTor(`${remote(upstream)}/profile.json`, {
    headers: { accept: "application/json" },
  })
  assert.equal(response.status, 200)
  assert.deepEqual(usernames(socks), [null])

  up = false
  await assert.rejects(fetchTor(`${remote(upstream)}/profile.json`), /Tor is not connected/)
  assert.deepEqual(usernames(socks), [null])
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
  const origin = `https://upstream.test:${upstreamPort}`
  const fetchTor = torFetch(
    torRouteOn(socks, () => true),
    { bodyLimit: 32 },
  )

  assert.equal((await fetchTor(`${origin}/7`)).status, 200)
  assert.deepEqual(hops, ["/7", "/8", "/9", "/10"])
  await assert.rejects(fetchTor(`${origin}/1`), /too many redirects/)
  await assert.rejects(fetchTor(`${origin}/plain`), /redirected off https/)
  await assert.rejects(fetchTor(`${origin}/big`), /too large/)
  assert.ok(usernames(socks).every((name) => name === null))
})
