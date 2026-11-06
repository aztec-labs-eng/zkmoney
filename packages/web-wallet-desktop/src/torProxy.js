"use strict"

// The user's Tor proxy: Tor Browser, a system Tor, or any SOCKS5 proxy on this computer. The
// launcher never starts Tor itself; it checks that the proxy answers.

const net = require("node:net")

// Tor Browser's SOCKS port. A system Tor listens on 9050.
const DEFAULT_TOR_PROXY = "127.0.0.1:9150"
const CHECK_TIMEOUT_MS = 3_000
const WATCH_INTERVAL_MS = 5_000

// "127.0.0.1:<port>" or "localhost:<port>". The proxy must run on this computer.
function parseProxyAddress(value) {
  const match = /^(127\.0\.0\.1|localhost):(\d{1,5})$/i.exec(String(value).trim())
  const port = match ? Number(match[2]) : 0
  if (port < 1 || port > 65535) {
    throw new Error(`The Tor proxy must be 127.0.0.1:<port> or localhost:<port>: ${String(value)}`)
  }
  return { host: "127.0.0.1", port, address: `127.0.0.1:${port}` }
}

// True when the proxy answers a SOCKS5 greeting and accepts username and password login, which
// the launcher uses to give each group its own Tor circuit.
function checkProxy({ host, port }, timeoutMs = CHECK_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    const done = (reachable) => {
      socket.destroy()
      resolve(reachable)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once("error", () => done(false))
    socket.once("close", () => done(false))
    // Version 5, one method: username and password.
    socket.once("connect", () => socket.write(Buffer.from([0x05, 0x01, 0x02])))
    socket.once("data", (reply) =>
      done(reply.length >= 2 && reply[0] === 0x05 && reply[1] === 0x02),
    )
  })
}

// Checks the proxy every `intervalMs`. `reachable()` is the last answer; it starts true because
// the launcher checks the proxy before it opens the wallet.
function watchProxy(proxy, { intervalMs = WATCH_INTERVAL_MS, check = checkProxy } = {}) {
  let reachable = true
  let checking = false
  const timer = setInterval(async () => {
    if (checking) return
    checking = true
    reachable = await check(proxy)
    checking = false
  }, intervalMs)
  timer.unref()
  return {
    reachable: () => reachable,
    stop: () => clearInterval(timer),
  }
}

// The launcher's view of the Tor proxy: "off", "connected" or "unreachable". The L1 proxy forwards
// requests only while it is "connected".
function createTorStatus({ enabled, reachable }) {
  const state = () => (!enabled ? "off" : reachable() ? "connected" : "unreachable")
  return { state, up: () => state() === "connected" }
}

module.exports = {
  DEFAULT_TOR_PROXY,
  checkProxy,
  createTorStatus,
  parseProxyAddress,
  watchProxy,
}
