"use strict"
// Input refusals, routing and agent eviction. The privacy properties are in privacy.test.js.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const http = require("node:http")
const { L1_SERVICE } = require("../src/proxy")
const { listen, post, startLauncher, startUpstream, waitFor } = require("./fake-tor")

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
