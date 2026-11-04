"use strict"

const http = require("node:http")
const https = require("node:https")
const { SocksClient } = require("socks")

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
])

const UPSTREAM_TIMEOUT_MS = 120_000

// Mirrors the vite/vercel rewrite: strip the prefix, keep the remainder — an empty
// remainder must become "/" (the enclave RPC lives at the target's root).
function upstreamPathFor(requestUrl, prefix, targetUrl) {
  const suffix = requestUrl.slice(prefix.length) || "/"
  return targetUrl.pathname.replace(/\/$/, "") + suffix
}

function filterHeaders(headers) {
  const filtered = {}
  for (const [key, value] of Object.entries(headers)) {
    if (!HOP_BY_HOP.has(key.toLowerCase())) {
      filtered[key] = value
    }
  }
  return filtered
}

// A network error or timeout answers 502; an upstream 5xx is relayed as-is.
function proxyRequest(request, response, { prefix, target }) {
  const targetUrl = new URL(target)
  const headers = filterHeaders(request.headers)
  headers.host = targetUrl.host

  const failOver = () => {
    if (!response.headersSent) {
      response.writeHead(502, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      })
    }
    response.end("Bad gateway")
  }

  const transport = targetUrl.protocol === "https:" ? https : http
  const upstream = transport.request(
    {
      hostname: targetUrl.hostname,
      port: targetUrl.port || (targetUrl.protocol === "https:" ? 443 : 80),
      path: upstreamPathFor(request.url, prefix, targetUrl),
      method: request.method,
      headers,
    },
    (upstreamResponse) => {
      const outHeaders = filterHeaders(upstreamResponse.headers)
      outHeaders["cache-control"] = "no-store"
      response.writeHead(upstreamResponse.statusCode || 502, outHeaders)
      upstreamResponse.pipe(response)
    },
  )

  upstream.setTimeout(UPSTREAM_TIMEOUT_MS, () => upstream.destroy(new Error("upstream timeout")))
  upstream.on("error", failOver)
  request.pipe(upstream)
}

// Longest matching prefix wins; a prefix matches exactly or at a "/" boundary.
function matchProxy(pathname, proxies) {
  let match
  for (const [prefix, target] of Object.entries(proxies || {})) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      if (!match || prefix.length > match.prefix.length) {
        match = { prefix, target }
      }
    }
  }
  return match
}

const L1_PROXY_PREFIX = "/svc/l1/"
const L1_UPSTREAM_HEADER = "x-obsidion-l1-upstream"
const L1_UPSTREAM_TIMEOUT_MS = 60_000
const MAX_GROUP_AGENTS = 256
const GROUP_PATTERN = /^[a-z]+(?::[A-Za-z0-9_-]{1,80})?$/
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])
// Sent upstream; anything else (cookies, user agent, referrer) stays on the machine.
const L1_REQUEST_HEADERS = ["content-type", "content-length", "accept", "accept-encoding", "origin"]

// An absolute https URL, or plain http on loopback (the sandbox's anvil). Null when neither.
function parseL1Upstream(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value)) return null
  let url
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.username || url.password) return null
  if (url.protocol === "https:") return url
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname) ? url : null
}

function sendText(response, statusCode, text) {
  response.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  })
  response.end(text)
}

// An https.Agent whose sockets reach the upstream through SOCKS5 with these credentials. Tor gives
// each username its own circuit (IsolateSOCKSAuth) and resolves the hostname itself.
class SocksHttpsAgent extends https.Agent {
  constructor({ socksPort, userId, password, ...options }) {
    super(options)
    this.socks = { host: "127.0.0.1", port: socksPort, type: 5, userId, password }
  }

  createConnection(options, callback) {
    SocksClient.createConnection({
      proxy: this.socks,
      command: "connect",
      destination: { host: options.host, port: Number(options.port) },
      timeout: L1_UPSTREAM_TIMEOUT_MS,
    }).then(
      ({ socket }) => {
        let tlsSocket
        try {
          tlsSocket = super.createConnection({ ...options, socket })
        } catch (error) {
          socket.destroy()
          callback(error)
          return
        }
        callback(null, tlsSocket)
      },
      (error) => callback(error),
    )
  }
}

/**
 * The `POST /svc/l1/<group>` forwarder. Each group has its own keep-alive agent, so two groups
 * never share a connection or TLS session. With `socksPort` set, the agent dials through Tor with
 * the group as its SOCKS username, so groups never share a circuit, and every request is refused
 * while `torUp()` is false (fail closed). A plain-http upstream, loopback only, is dialed directly:
 * it never leaves the machine, and Tor refuses it. Returns a handler that answers true when it took the request.
 * Group names and upstream URLs are never logged.
 */
function createIsolatingProxy({
  socksPort = null,
  password = "",
  defaultUpstream = null,
  torUp = () => true,
  // Extra agent options, such as a test CA.
  agentOptions = {},
  maxAgents = MAX_GROUP_AGENTS,
}) {
  // Insertion order is recency order: a use moves the agent to the end.
  const agents = new Map()

  const agentFor = (group, url) => {
    const viaTor = socksPort !== null && url.protocol === "https:"
    const key = `${viaTor ? "tor" : url.protocol}|${group}`
    let agent = agents.get(key)
    if (agent) {
      agents.delete(key)
    } else {
      const options = { keepAlive: true, ...agentOptions }
      if (viaTor) agent = new SocksHttpsAgent({ ...options, socksPort, userId: group, password })
      else agent = url.protocol === "https:" ? new https.Agent(options) : new http.Agent(options)
      if (agents.size >= maxAgents) {
        const [oldestKey, oldest] = agents.entries().next().value
        agents.delete(oldestKey)
        oldest.destroy()
      }
    }
    agents.set(key, agent)
    return agent
  }

  const handle = (request, response, pathname) => {
    if (!pathname.startsWith(L1_PROXY_PREFIX)) return false
    if (request.method !== "POST") {
      response.writeHead(405, { "Allow": "POST", "Cache-Control": "no-store" })
      response.end()
      return true
    }
    const group = pathname.slice(L1_PROXY_PREFIX.length)
    if (!GROUP_PATTERN.test(group)) {
      sendText(response, 400, "Bad isolation group")
      return true
    }
    const header = request.headers[L1_UPSTREAM_HEADER]
    if (header === "default" && !defaultUpstream) {
      sendText(response, 502, "No default L1 RPC")
      return true
    }
    const url = parseL1Upstream(header === "default" ? defaultUpstream : header)
    if (!url) {
      sendText(response, 400, "Bad L1 upstream")
      return true
    }
    if (socksPort !== null && !torUp()) {
      sendText(response, 503, "Tor is not connected")
      return true
    }

    const headers = { host: url.host }
    for (const name of L1_REQUEST_HEADERS) {
      if (request.headers[name] !== undefined) headers[name] = request.headers[name]
    }
    const upstream = (url.protocol === "https:" ? https : http).request(
      {
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: "POST",
        headers,
        agent: agentFor(group, url),
      },
      (upstreamResponse) => {
        const outHeaders = filterHeaders(upstreamResponse.headers)
        delete outHeaders["set-cookie"]
        outHeaders["cache-control"] = "no-store"
        response.writeHead(upstreamResponse.statusCode || 502, outHeaders)
        upstreamResponse.pipe(response)
      },
    )
    upstream.setTimeout(L1_UPSTREAM_TIMEOUT_MS, () => upstream.destroy(new Error("timeout")))
    upstream.on("error", () => {
      if (response.headersSent) response.destroy()
      else sendText(response, 502, "Bad gateway")
    })
    request.pipe(upstream)
    return true
  }

  handle.destroy = () => {
    for (const agent of agents.values()) agent.destroy()
    agents.clear()
  }
  return handle
}

module.exports = {
  L1_PROXY_PREFIX,
  createIsolatingProxy,
  matchProxy,
  parseL1Upstream,
  proxyRequest,
  upstreamPathFor,
}
