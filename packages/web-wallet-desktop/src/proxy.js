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
// With `tor` (createTorRoute), the request goes through Tor and is refused while Tor is down.
function proxyRequest(request, response, { prefix, target }, tor = null) {
  const targetUrl = new URL(target)
  if (tor && !tor.up()) {
    sendText(response, 503, "Tor is not connected")
    request.resume()
    return
  }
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
      ...(tor ? { agent: tor.agentFor(targetUrl) } : {}),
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
// One deadline for the whole exchange, above the wallet's own 15 s and 30 s.
const L1_DEADLINE_MS = 60_000
const L1_BODY_LIMIT = 5 * 1024 * 1024
const MAX_GROUP_AGENTS = 256
const GROUP_PATTERN = /^[a-z]+(?::[A-Za-z0-9_-]{1,80})?$/
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])
// Sent upstream; anything else (cookies, user agent, referrer) stays on the machine.
// No accept-encoding: the answer is read to restore the page's JSON-RPC ids.
const L1_REQUEST_HEADERS = ["content-type", "accept", "origin"]
// Relayed to the page; anything else (cookies, Clear-Site-Data, CSP) is the upstream's business.
const L1_RESPONSE_HEADERS = ["content-type", "content-encoding"]

const NODE_PROXY_PREFIX = "/svc/node/"
// Node groups nest one level deeper: `leaf:<tree>:<bucket>`.
const NODE_GROUP_PATTERN = /^[a-z]+(?::[A-Za-z0-9_-]{1,80}){0,2}$/
// The node's API key rides as `x-api-key`.
const NODE_ROUTE = {
  prefix: NODE_PROXY_PREFIX,
  upstreamHeader: "x-obsidion-node-upstream",
  groupPattern: NODE_GROUP_PATTERN,
  requestHeaders: [...L1_REQUEST_HEADERS, "x-api-key"],
  upstreamLabel: "node",
}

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
      timeout: L1_DEADLINE_MS,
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

// Plain http through Tor, for a non-loopback http target.
class SocksHttpAgent extends http.Agent {
  constructor({ socksPort, ...options }) {
    super(options)
    this.socks = { host: "127.0.0.1", port: socksPort, type: 5 }
  }

  createConnection(options, callback) {
    SocksClient.createConnection({
      proxy: this.socks,
      command: "connect",
      destination: { host: options.host, port: Number(options.port) },
      timeout: L1_DEADLINE_MS,
    }).then(
      ({ socket }) => callback(null, socket),
      (error) => callback(error),
    )
  }
}

/**
 * The launcher's own traffic under Tor: the configured proxies and the profile probe. It dials
 * through the SOCKS port with no username, so it shares one circuit, as Chrome does. A loopback
 * target never leaves the machine and is dialed directly. Null with Tor off.
 */
function createTorRoute({ socksPort, torUp, agentOptions = {} }) {
  if (socksPort === null || socksPort === undefined) return null
  const options = { keepAlive: true, ...agentOptions }
  const httpsAgent = new SocksHttpsAgent({ ...options, socksPort })
  const httpAgent = new SocksHttpAgent({ ...options, socksPort })
  return {
    up: torUp,
    agentFor(url) {
      if (LOOPBACK_HOSTS.has(url.hostname)) return undefined
      return url.protocol === "https:" ? httpsAgent : httpAgent
    },
    destroy() {
      httpsAgent.destroy()
      httpAgent.destroy()
    },
  }
}

const TOR_FETCH_REDIRECTS = 3
const TOR_FETCH_BODY_LIMIT = 1024 * 1024

// The fetch subset the profile probe uses, over the Tor route; refused while Tor is down. It
// follows up to three redirects to https URLs, through the same route.
function torFetch(tor, { bodyLimit = TOR_FETCH_BODY_LIMIT } = {}) {
  const once = (target, headers, signal) =>
    new Promise((resolve, reject) => {
      if (!tor.up()) {
        reject(new Error("Tor is not connected"))
        return
      }
      const request = (target.protocol === "https:" ? https : http).request(
        target,
        { headers, signal, agent: tor.agentFor(target) },
        (response) => {
          const status = response.statusCode || 0
          if (status >= 300 && status < 400 && response.headers.location) {
            response.resume()
            resolve({ redirect: new URL(response.headers.location, target) })
            return
          }
          const chunks = []
          let size = 0
          response.on("data", (chunk) => {
            size += chunk.length
            if (size > bodyLimit) {
              response.destroy(new Error("the response is too large"))
              return
            }
            chunks.push(chunk)
          })
          response.on("error", reject)
          response.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8")
            resolve({ status, ok: status >= 200 && status < 300, json: async () => JSON.parse(text) })
          })
        },
      )
      request.on("error", reject)
      request.end()
    })
  return async (url, { headers = {}, signal } = {}) => {
    let target = new URL(url)
    for (let hops = 0; ; hops++) {
      const answer = await once(target, headers, signal)
      if (!answer.redirect) return answer
      if (hops >= TOR_FETCH_REDIRECTS) throw new Error("too many redirects")
      if (answer.redirect.protocol !== "https:") throw new Error("redirected off https")
      target = answer.redirect
    }
  }
}

// viem numbers JSON-RPC ids from one page-wide counter, which would let the upstream join groups:
// each group's requests take ids from a sequence of its own, and the answer gets the page's back.
// A body that is not JSON passes unchanged. `ids` maps the sent ids to the page's.
function renumber(body, entry, ids) {
  const swap = (message) => {
    if (message === null || typeof message !== "object" || !("id" in message)) return
    ids.set(++entry.lastId, message.id)
    message.id = entry.lastId
  }
  const parsed = parseJson(body)
  if (parsed === undefined) return body
  Array.isArray(parsed) ? parsed.forEach(swap) : swap(parsed)
  return Buffer.from(JSON.stringify(parsed))
}

function restoreIds(body, ids) {
  const parsed = ids.size ? parseJson(body) : undefined
  if (parsed === undefined) return body
  const back = (message) => {
    if (message !== null && typeof message === "object" && ids.has(message.id)) {
      message.id = ids.get(message.id)
    }
  }
  Array.isArray(parsed) ? parsed.forEach(back) : back(parsed)
  return Buffer.from(JSON.stringify(parsed))
}

function parseJson(buffer) {
  try {
    return JSON.parse(buffer.toString("utf8"))
  } catch {
    return undefined
  }
}

/**
 * The `POST /svc/l1/<group>` forwarder: one keep-alive agent per group, so groups never share a
 * connection. With `socksPort`, each agent dials Tor with the group as its SOCKS username (its own
 * circuit), and requests are refused while `torUp()` is false. Plain http (loopback only) is dialed
 * directly. Upstream redirects are refused. The handler returns true when it took the request.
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
  deadlineMs = L1_DEADLINE_MS,
  bodyLimit = L1_BODY_LIMIT,
  // The route this forwarder serves; `/svc/l1/<group>` unless given.
  prefix = L1_PROXY_PREFIX,
  upstreamHeader = L1_UPSTREAM_HEADER,
  groupPattern = GROUP_PATTERN,
  requestHeaders = L1_REQUEST_HEADERS,
  upstreamLabel = "L1",
}) {
  // key -> { agent, inFlight }. Insertion order is recency order: a use moves the entry to the end.
  const agents = new Map()

  // An evicted agent closes once its last request ends, so eviction never cuts a request short.
  const release = (entry) => {
    entry.inFlight--
    if (entry.evicted && entry.inFlight === 0) entry.agent.destroy()
  }

  const entryFor = (group, url) => {
    const viaTor = socksPort !== null && url.protocol === "https:"
    const key = `${viaTor ? "tor" : url.protocol}|${group}`
    let entry = agents.get(key)
    if (entry) {
      agents.delete(key)
    } else {
      const options = { keepAlive: true, ...agentOptions }
      const agent = viaTor
        ? new SocksHttpsAgent({ ...options, socksPort, userId: group, password })
        : new (url.protocol === "https:" ? https : http).Agent(options)
      entry = { agent, inFlight: 0, evicted: false, lastId: 0 }
      if (agents.size >= maxAgents) {
        const [oldestKey, oldest] = agents.entries().next().value
        agents.delete(oldestKey)
        oldest.evicted = true
        if (oldest.inFlight === 0) oldest.agent.destroy()
      }
    }
    agents.set(key, entry)
    entry.inFlight++
    return entry
  }

  const handle = (request, response, pathname) => {
    if (!pathname.startsWith(prefix)) return false
    if (request.method !== "POST") {
      response.writeHead(405, { "Allow": "POST", "Cache-Control": "no-store" })
      response.end()
      return true
    }
    const group = pathname.slice(prefix.length)
    if (!groupPattern.test(group)) {
      sendText(response, 400, "Bad isolation group")
      return true
    }
    const header = request.headers[upstreamHeader]
    if (header === "default" && !defaultUpstream) {
      sendText(response, 502, `No default ${upstreamLabel} upstream`)
      return true
    }
    const url = parseL1Upstream(header === "default" ? defaultUpstream : header)
    if (!url) {
      sendText(response, 400, `Bad ${upstreamLabel} upstream`)
      return true
    }
    if (Number(request.headers["content-length"]) > bodyLimit) {
      sendText(response, 413, "Body too large")
      request.resume()
      return true
    }
    if (socksPort !== null && !torUp()) {
      sendText(response, 503, "Tor is not connected")
      return true
    }

    const headers = { host: url.host }
    for (const name of requestHeaders) {
      if (request.headers[name] !== undefined) headers[name] = request.headers[name]
    }
    const entry = entryFor(group, url)
    let done = false
    const ids = new Map()
    const finish = (statusCode, text) => {
      if (done) return
      done = true
      clearTimeout(deadline)
      release(entry)
      if (statusCode && !response.headersSent) sendText(response, statusCode, text)
      else if (!response.writableEnded) response.destroy()
    }

    const upstream = (url.protocol === "https:" ? https : http).request(
      {
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: "POST",
        headers,
        agent: entry.agent,
      },
      (upstreamResponse) => {
        const status = upstreamResponse.statusCode || 502
        if (status >= 300 && status < 400) {
          upstreamResponse.resume()
          finish(502, "Upstream redirected")
          return
        }
        const chunks = []
        upstreamResponse.on("data", (chunk) => chunks.push(chunk))
        upstreamResponse.on("error", () => finish(502, "Bad gateway"))
        upstreamResponse.on("end", () => {
          if (done) return
          const answer = restoreIds(Buffer.concat(chunks), ids)
          const outHeaders = { "cache-control": "no-store", "content-length": answer.length }
          for (const name of L1_RESPONSE_HEADERS) {
            if (upstreamResponse.headers[name] !== undefined) {
              outHeaders[name] = upstreamResponse.headers[name]
            }
          }
          response.writeHead(status, outHeaders)
          response.end(answer)
          finish(null)
        })
      },
    )
    const deadline = setTimeout(() => {
      upstream.destroy()
      finish(504, "Upstream timed out")
    }, deadlineMs)
    upstream.on("error", () => finish(502, "Bad gateway"))
    // The page went away: stop the upstream exchange with it.
    response.on("close", () => {
      if (!response.writableFinished) upstream.destroy()
    })

    const chunks = []
    let size = 0
    request.on("data", (chunk) => {
      size += chunk.length
      if (size <= bodyLimit) return chunks.push(chunk)
      upstream.destroy()
      finish(413, "Body too large")
    })
    request.on("error", () => {
      upstream.destroy()
      finish(502, "Bad gateway")
    })
    request.on("end", () => {
      if (done) return
      const body = renumber(Buffer.concat(chunks), entry, ids)
      upstream.setHeader("content-length", body.length)
      upstream.end(body)
    })
    return true
  }

  handle.destroy = () => {
    for (const { agent } of agents.values()) agent.destroy()
    agents.clear()
  }
  return handle
}

/**
 * The `POST /svc/node/<group>` forwarder for Aztec node JSON-RPC: the same per-group agents as
 * `/svc/l1`, in a map of its own, with the node in `X-Obsidion-Node-Upstream`.
 */
function createNodeProxy(options) {
  return createIsolatingProxy({ ...options, ...NODE_ROUTE })
}

module.exports = {
  L1_PROXY_PREFIX,
  NODE_PROXY_PREFIX,
  createIsolatingProxy,
  createNodeProxy,
  createTorRoute,
  torFetch,
  matchProxy,
  parseL1Upstream,
  proxyRequest,
  upstreamPathFor,
}
