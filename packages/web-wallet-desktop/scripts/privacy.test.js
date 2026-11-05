"use strict"
// Privacy properties of the launcher's Tor traffic, end to end: wallet-shaped JSON-RPC through its
// server, a fake Tor, and an upstream. The wallet side (a client made without a group gets one of
// its own; the hosted build sends one plain batch) is web-wallet's l1Transport.test.ts.
const { after, test } = require("node:test")
const assert = require("node:assert/strict")
const http = require("node:http")
const { L1_SERVICE, NODE_SERVICE, createTorRoute, torFetch } = require("../src/proxy")
const { createTorStatus } = require("../src/torProxy")
const { listen, post, startLauncher, startSocks, startUpstream } = require("./fake-tor")

const PASSWORD = "launch-secret"
const A = "0x00000000000000000000000000000000000000a1"
const B = "0x00000000000000000000000000000000000000b2"
const C = "0x00000000000000000000000000000000000000c3"
const D = "0x00000000000000000000000000000000000000d4"

async function torOn({ refuse, ...options } = {}) {
  const socks = await startSocks()
  // `refuse` sees the SOCKS connection a request came through.
  const upstream = await startUpstream({
    refuse: (request) =>
      refuse?.(socks.connections.find((c) => c.relayPort === request.socket.remotePort)),
  })
  const port = await startLauncher({
    services: {
      l1: { ...L1_SERVICE, defaultUpstream: `${upstream.url}/baked` },
      node: NODE_SERVICE,
    },
    socksPort: socks.port,
    password: PASSWORD,
    ...options,
  })
  return { upstream, socks, port }
}

// viem's batches: ids from one page-wide counter.
let pageId = 0
const batch = (...addresses) =>
  addresses.map((address) => ({
    jsonrpc: "2.0",
    id: ++pageId,
    method: "eth_getBalance",
    params: [address, "latest"],
  }))

const send = (port, group, messages, upstream = "default") =>
  post(port, `/svc/l1/${group}`, {
    upstream,
    body: JSON.stringify(messages),
    headers: { "Cookie": "session=1", "User-Agent": "wallet", "Referer": "https://localhost/" },
  })

test("with Tor on, each group reaches the upstream through SOCKS alone, on its own circuit and ids", async () => {
  const { upstream, socks, port } = await torOn()
  const sent = {
    [`deposit:${A}`]: [batch(A, A), batch(A)],
    "withdrawal:wd_b": [batch(B)],
    "once:0123456789abcdef": [batch(C)],
    "once:fedcba9876543210": [batch(D)],
  }
  const calls = Object.entries(sent).flatMap(([group, batches]) =>
    batches.map(async (messages) => ({ messages, answer: await send(port, group, messages) })),
  )
  const results = await Promise.all(calls)

  // The page gets its own ids back, with each answer and none of the upstream's headers.
  for (const { messages, answer } of results) {
    assert.equal(answer.status, 200)
    assert.equal(answer.headers["set-cookie"], undefined)
    assert.equal(answer.headers["cache-control"], "no-store")
    assert.deepEqual(
      JSON.parse(answer.body).map((m) => [m.id, m.result]),
      messages.map((m) => [m.id, m.params[0]]),
    )
  }

  // Nothing reaches the upstream except through SOCKS, to the upstream itself.
  const viaSocks = new Map(socks.connections.map((c) => [c.relayPort, c]))
  for (const request of upstream.seen.requests) assert.ok(viaSocks.has(request.port))
  for (const c of socks.connections) {
    assert.deepEqual([c.host, c.port], ["127.0.0.1", upstream.port])
    assert.ok(c.password.startsWith(`${PASSWORD}#`))
  }

  // Each SOCKS username and connection carries one group's addresses, with its own JSON-RPC ids.
  const byUsername = new Map()
  const byConnection = new Map()
  for (const request of upstream.seen.requests) {
    const { username } = viaSocks.get(request.port)
    const addresses = request.json.map((m) => m.params[0])
    for (const [map, key] of [
      [byUsername, username],
      [byConnection, request.port],
    ]) {
      if (!map.has(key)) map.set(key, { addresses: new Set(), ids: [] })
      addresses.forEach((a) => map.get(key).addresses.add(a))
    }
    byUsername.get(username).ids.push(...request.json.map((m) => m.id))
    assert.equal(request.path, "/baked")
    for (const header of ["cookie", "user-agent", "referer", "x-obsidion-l1-upstream"]) {
      assert.equal(request.headers[header], undefined, header)
    }
  }
  assert.deepEqual(
    [...byUsername.keys()].sort(),
    Object.keys(sent)
      .map((group) => `l1/${group}`)
      .sort(),
  )
  for (const { addresses } of [...byUsername.values(), ...byConnection.values()]) {
    assert.equal(addresses.size, 1)
  }
  for (const { ids } of byUsername.values()) {
    assert.deepEqual(
      ids.sort((x, y) => x - y),
      ids.map((_, i) => i + 1),
    )
  }
})

test("while the Tor proxy is unreachable, answers 503 and nothing reaches SOCKS or the upstream", async () => {
  let reachable = false
  const status = createTorStatus({ enabled: true, reachable: () => reachable })
  const { upstream, socks, port } = await torOn({ torUp: status.up })
  const statusOf = async () => (await send(port, "shared", batch(A))).status

  assert.equal(await statusOf(), 503)
  reachable = true
  assert.equal(await statusOf(), 200)
  reachable = false
  assert.equal(await statusOf(), 503)
  assert.equal(upstream.seen.requests.length, 1)
  assert.equal(socks.connections.length, 1)
  reachable = true
  assert.equal(await statusOf(), 200)
})

test("refuses redirects and cross-site callers, and holds the size caps and the deadline", async () => {
  const { upstream, port } = await torOn({ bodyLimit: 512, deadlineMs: 1000 })
  const at = (path) => `${upstream.url}${path}`

  const redirected = await send(port, "shared", batch(A), at("/redirect"))
  assert.equal(redirected.status, 502)
  assert.equal(redirected.headers.location, undefined)
  assert.equal((await send(port, "shared", batch(A), at("/big"))).status, 502)
  assert.equal((await send(port, "shared", batch(A), at("/hang"))).status, 504)
  const requests = upstream.seen.requests.length
  assert.equal((await send(port, "shared", batch(...Array(20).fill(A)))).status, 413)
  const chunked = await post(port, "/svc/l1/shared", {
    upstream: "default",
    body: JSON.stringify(batch(...Array(20).fill(A))),
    headers: { "Transfer-Encoding": "chunked" },
  })
  assert.equal(chunked.status, 413)
  const crossSite = await post(port, "/svc/l1/shared", {
    upstream: "default",
    headers: { "Sec-Fetch-Site": "cross-site" },
  })
  assert.equal(crossSite.status, 403)
  assert.equal(upstream.seen.requests.length, requests)
})

test("asks for an unencoded answer and refuses an encoded one, which would keep the upstream's ids", async () => {
  const { upstream, port } = await torOn()
  const encoded = await send(port, "shared", batch(A), `${upstream.url}/gzip`)
  assert.equal(encoded.status, 502)
  assert.equal(encoded.headers["content-encoding"], undefined)
  assert.equal(upstream.seen.requests.at(-1).headers["accept-encoding"], "identity")
})

test("a refused circuit is replaced: the request is resent on a new SOCKS identity", async () => {
  let refused
  const { upstream, socks, port } = await torOn({
    refuse: (c) => (refused ??= c.password) === c.password,
  })
  const messages = batch(A)
  const answer = await send(port, "shared", messages)
  assert.equal(answer.status, 200)
  assert.equal(JSON.parse(answer.body)[0].id, messages[0].id)
  const [first, second] = socks.connections
  assert.equal(first.username, second.username)
  assert.notEqual(first.password, second.password)
  // The next request keeps the new circuit.
  assert.equal((await send(port, "shared", batch(A))).status, 200)
  assert.equal(socks.connections.length, 2)
  assert.equal(upstream.seen.requests.length, 3)
})

test("after three refused circuits the page gets the 403; an answer already begun is never resent", async () => {
  const { upstream, socks, port } = await torOn({ refuse: (c) => c.username === "l1/blocked" })
  assert.equal((await send(port, "blocked", batch(A))).status, 403)
  assert.equal(new Set(socks.connections.map((c) => c.password)).size, 3)
  assert.equal(upstream.seen.requests.length, 3)

  assert.equal((await send(port, "shared", batch(A), `${upstream.url}/cut`)).status, 502)
  assert.equal(upstream.seen.requests.length, 4)
})

test("node groups get their own SOCKS usernames, apart from an L1 group of the same name", async () => {
  const { upstream, socks, port } = await torOn()
  const node = (
    group,
    upstreamUrl = `${upstream.url}/node`,
    { path = "/svc/node", ...extra } = {},
  ) =>
    post(port, path, {
      headers: {
        "X-Obsidion-Node-Upstream": upstreamUrl,
        "X-Api-Key": "k",
        ...(group === undefined ? {} : { "X-Obsidion-Node-Group": group }),
        ...extra,
      },
    })
  const groups = ["shared", "tx:0xab12", "leaf:note-hash:3", "leaf:nullifier:3", "block:5"]

  for (const answer of await Promise.all(groups.map((group) => node(group)))) {
    assert.equal(answer.status, 200)
  }
  assert.equal((await send(port, "shared", batch(A))).status, 200)

  assert.deepEqual(
    socks.connections.map((c) => c.username).sort(),
    [...groups.map((group) => `node/${group}`), "l1/shared"].sort(),
  )
  for (const request of upstream.seen.requests.filter((r) => r.path === "/node")) {
    assert.equal(request.headers["x-api-key"], "k")
    assert.equal(request.headers["x-obsidion-node-upstream"], undefined)
    assert.equal(request.headers["x-obsidion-node-group"], undefined)
  }
  const requests = upstream.seen.requests.length
  for (const group of [undefined, "", "Shared", "leaf:a:b:c", `tx:${"x".repeat(81)}`]) {
    assert.equal((await node(group)).status, 400, group)
  }
  // The group never rides in the path.
  assert.equal((await node("shared", undefined, { path: "/svc/node/shared" })).status, 400)
  assert.equal((await node(undefined, undefined, { path: "/svc/node/shared" })).status, 400)
  assert.equal((await node("shared", "http://node.example.invalid")).status, 400)
  assert.equal((await node("shared", "default")).status, 502)
  assert.equal((await node("shared", undefined, { "Sec-Fetch-Site": "cross-site" })).status, 403)
  assert.equal(upstream.seen.requests.length, requests)
})

test("refuses node requests while Tor is down", async () => {
  const { upstream, port } = await torOn({ torUp: () => false })
  const answer = await post(port, "/svc/node", {
    headers: { "X-Obsidion-Node-Upstream": `${upstream.url}/node`, "X-Obsidion-Node-Group": "a" },
  })
  assert.equal(answer.status, 503)
  assert.equal(upstream.seen.requests.length, 0)
})

// The launcher's own requests under Tor: the configured proxies and the profile probe.
async function launcherTor(torUp = () => true) {
  const upstream = await startUpstream()
  const socks = await startSocks()
  const torRoute = createTorRoute({
    socksPort: socks.port,
    torUp,
    agentOptions: { rejectUnauthorized: false },
  })
  after(() => torRoute.destroy())
  // A remote-looking name, which only the fake SOCKS server resolves.
  const remote = upstream.url.replace("127.0.0.1", "upstream.test")
  return { upstream, socks, torRoute, remote }
}

test("the launcher's own requests go through SOCKS with no username, and none while Tor is down", async () => {
  let up = true
  const { upstream, socks, torRoute, remote } = await launcherTor(() => up)
  const port = await startLauncher({ proxies: { "/svc/predicate": remote }, torRoute })
  const fetchTor = torFetch(torRoute)

  assert.equal((await post(port, "/svc/predicate/check")).status, 200)
  assert.equal((await fetchTor(`${remote}/profile.json`)).status, 200)
  assert.deepEqual(
    upstream.seen.requests.map((r) => r.path),
    ["/check", "/profile.json"],
  )
  assert.ok(socks.connections.length > 0)
  assert.ok(socks.connections.every((c) => c.username === null))

  up = false
  const connections = socks.connections.length
  assert.equal((await post(port, "/svc/predicate/check")).status, 503)
  await assert.rejects(fetchTor(`${remote}/profile.json`), /Tor is not connected/)
  assert.equal(upstream.seen.requests.length, 2)
  assert.equal(socks.connections.length, connections)

  // Loopback never leaves the machine: dialed directly.
  up = true
  const local = http.createServer((_request, response) => response.end("{}"))
  const localPort = await listen(local)
  after(() => {
    local.closeAllConnections()
    local.close()
  })
  assert.equal((await fetchTor(`http://127.0.0.1:${localPort}/`)).status, 200)
  assert.equal(socks.connections.length, connections)
})

test("the probe's fetch follows at most three https redirects, and caps the body", async () => {
  const { upstream, remote, torRoute } = await launcherTor()
  const fetchTor = torFetch(torRoute, { bodyLimit: 512 })

  assert.equal((await fetchTor(`${remote}/hop/3`)).status, 200)
  assert.deepEqual(
    upstream.seen.requests.map((r) => r.path),
    ["/hop/3", "/hop/2", "/hop/1", "/hop/0"],
  )
  await assert.rejects(fetchTor(`${remote}/hop/4`), /too many redirects/)
  await assert.rejects(fetchTor(`${remote}/redirect`), /redirected off https/)
  await assert.rejects(fetchTor(`${remote}/big`), /too large/)
})
