"use strict"

const { test } = require("node:test")
const assert = require("node:assert/strict")
const net = require("node:net")
const { once } = require("node:events")
const { checkProxy, parseProxyAddress, watchProxy } = require("../src/torProxy")

// Answers each SOCKS5 greeting with `reply`.
async function fakeSocks(reply) {
  const server = net.createServer((socket) => {
    socket.once("data", () => socket.write(Buffer.from(reply)))
    socket.on("error", () => {})
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return { server, proxy: parseProxyAddress(`127.0.0.1:${server.address().port}`) }
}

test("parses a proxy address on this computer", () => {
  assert.deepEqual(parseProxyAddress(" localhost:9050 "), {
    host: "127.0.0.1",
    port: 9050,
    address: "127.0.0.1:9050",
  })
  for (const bad of ["127.0.0.1", "127.0.0.1:0", "127.0.0.1:65536", "10.0.0.2:9050", "tor:9050"]) {
    assert.throws(() => parseProxyAddress(bad), /must be 127\.0\.0\.1:<port>/)
  }
})

test("a proxy is reachable only when it accepts username and password login", async () => {
  const good = await fakeSocks([0x05, 0x02])
  const noLogin = await fakeSocks([0x05, 0xff])
  try {
    assert.equal(await checkProxy(good.proxy), true)
    assert.equal(await checkProxy(noLogin.proxy), false)
  } finally {
    good.server.close()
    noLogin.server.close()
  }
  assert.equal(await checkProxy(good.proxy), false)
})

test("the watch reports the latest check", async () => {
  let up = false
  const watch = watchProxy(null, { intervalMs: 5, check: async () => up })
  try {
    assert.equal(watch.reachable(), true)
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(watch.reachable(), false)
    up = true
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(watch.reachable(), true)
  } finally {
    watch.stop()
  }
})
