"use strict"
// Input refusals, routing and agent eviction. The privacy properties are in privacy.test.js.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const http = require("node:http")
const https = require("node:https")
const { L1_SERVICE, NODE_SERVICE } = require("../src/proxy")
const { listen, post, startLauncher, startSocks, startUpstream, waitFor } = require("./fake-tor")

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

const usernames = (socks) => socks.connections.map((c) => c.username)

test("/svc/node gives each node group its own SOCKS username, passes the API key, and refuses bad input", async () => {
  const upstream = await startUpstream()
  const socks = await startSocks()
  const port = await startLauncher({
    services: { node: NODE_SERVICE },
    socksPort: socks.port,
    password: "p",
  })
  const node = (group, upstreamUrl = `${upstream.url}/node`) =>
    post(port, `/svc/node/${group}`, {
      headers: { "X-Obsidion-Node-Upstream": upstreamUrl, "X-Api-Key": "k" },
    })
  const groups = ["tx:0xab12", "leaf:note-hash:3", "leaf:nullifier:3", `tags:${"f".repeat(40)}`]
  const responses = await Promise.all(groups.map((group) => node(group)))
  assert.deepEqual(
    responses.map((r) => r.status),
    [200, 200, 200, 200],
  )
  assert.deepEqual(usernames(socks).sort(), groups.map((group) => `node/${group}`).sort())
  const [seen] = upstream.seen.requests
  assert.equal(seen.path, "/node")
  assert.equal(seen.headers["x-api-key"], "k")
  assert.equal(seen.headers["x-obsidion-node-upstream"], undefined)

  for (const group of ["", "Shared", "leaf:a:b:c", `tx:${"x".repeat(81)}`]) {
    assert.equal((await node(group)).status, 400, group)
  }
  assert.equal((await node("shared", "http://node.example.invalid")).status, 400)
  assert.equal((await node("shared", "default")).status, 502)
})
