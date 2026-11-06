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
  if (tor && !tor.up()) return refuseTorDown(request, response)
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

const SERVICE_PREFIX = "/svc/"
// Time limit for a whole request and answer. Longer than the wallet's own timeouts (15 s, or 30 s
// under Tor), so the wallet's timeout fires first.
const DEADLINE_MS = 60_000
// Caps the request and the answer alike.
const BODY_LIMIT = 5 * 1024 * 1024
const MAX_GROUP_AGENTS = 256
// A group's agent, and with it its Tor circuit, is replaced after this long, or this long idle.
const AGENT_MAX_AGE_MS = 10 * 60_000
const AGENT_IDLE_MS = 2 * 60_000
// Resends on a new circuit after a refusal (some exits are blocked) or a failure before any answer.
const CIRCUIT_RETRIES = 2
const RETRY_STATUSES = new Set([403, 429])
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])
// Sent upstream; anything else (cookies, user agent, referrer) stays on the machine. The answer is
// asked for unencoded, since it is read to restore the page's JSON-RPC ids.
const REQUEST_HEADERS = ["content-type", "accept", "origin"]
// Headers relayed to the page; all others (cookies, Clear-Site-Data, CSP) are dropped.
const RESPONSE_HEADERS = ["content-type"]

/**
 * A service's upstream policy: the header that names the upstream and the pattern a group must
 * match. With a `defaultUpstream`, the header value `default` stands for it. With a `groupHeader`,
 * the group comes from that header on `POST /svc/<service>`, not from the path. `bodyLimit` and
 * `deadlineMs` replace the proxy's defaults.
 */
const L1_SERVICE = {
  upstreamHeader: "x-obsidion-l1-upstream",
  groupPattern: /^[a-z]+(?::[A-Za-z0-9_-]{1,80})?$/,
  requestHeaders: REQUEST_HEADERS,
}

// Node groups can have one more level (`leaf:<tree>:<bucket>`) and are sent in a header, since a
// node client's errors include its URL and a group can name a tx or a tag. The node's API key is
// sent as `x-api-key`. A tx with its proof, or logs with their effects, can exceed L1's size cap
// and deadline.
const NODE_SERVICE = {
  upstreamHeader: "x-obsidion-node-upstream",
  groupHeader: "x-obsidion-node-group",
  groupPattern: /^[a-z]+(?::[A-Za-z0-9_-]{1,80}){0,2}$/,
  requestHeaders: [...REQUEST_HEADERS, "x-api-key"],
  bodyLimit: 64 * 1024 * 1024,
  deadlineMs: 120_000,
}

// An absolute https URL, or plain http on loopback (the sandbox's anvil). Null when neither.
function parseUpstream(value) {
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

function refuseTorDown(request, response) {
  sendText(response, 503, "Tor is not connected")
  request.resume()
}

// Connects to `options`' host and port through SOCKS5. Tor resolves the hostname itself.
function dialSocks(socks, options) {
  return SocksClient.createConnection({
    proxy: socks,
    command: "connect",
    destination: { host: options.host, port: Number(options.port) },
    timeout: DEADLINE_MS,
  }).then(({ socket }) => socket)
}

// An https.Agent whose sockets reach the upstream through SOCKS5 with these credentials. Tor gives
// each username its own circuit (IsolateSOCKSAuth).
class SocksHttpsAgent extends https.Agent {
  constructor({ socksPort, userId, password, ...options }) {
    super(options)
    this.socks = { host: "127.0.0.1", port: socksPort, type: 5, userId, password }
  }

  createConnection(options, callback) {
    dialSocks(this.socks, options).then((socket) => {
      let tlsSocket
      try {
        tlsSocket = super.createConnection({ ...options, socket })
      } catch (error) {
        socket.destroy()
        callback(error)
        return
      }
      callback(null, tlsSocket)
    }, callback)
  }
}

function parseJson(buffer) {
  try {
    return JSON.parse(buffer.toString("utf8"))
  } catch {
    return undefined
  }
}

// The page numbers JSON-RPC ids from one counter, so the upstream could link groups by their ids.
// Each group's requests get ids from a sequence of their own instead; `ids` maps each sent id back
// to the page's. A body that is not JSON passes unchanged.
function renumber(body, entry, ids) {
  const parsed = parseJson(body)
  if (parsed === undefined) return body
  const swap = (message) => {
    if (message === null || typeof message !== "object" || !("id" in message)) return
    ids.set(++entry.lastId, message.id)
    message.id = entry.lastId
  }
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

// Reads a stream up to `limit` bytes and calls `done(error, body)` once. Past `limit`, the error
// has `tooLarge` set and the caller must end the stream.
function readCapped(stream, limit, done) {
  const chunks = []
  let size = 0
  let settled = false
  const settle = (error, body) => {
    if (settled) return
    settled = true
    done(error, body)
  }
  stream.on("data", (chunk) => {
    size += chunk.length
    if (size <= limit) return chunks.push(chunk)
    settle(Object.assign(new Error("too large"), { tooLarge: true }))
  })
  stream.on("error", (error) => settle(error))
  stream.on("end", () => settle(null, Buffer.concat(chunks)))
}

// Plain http through Tor with no username, for a non-loopback http target.
class SocksHttpAgent extends http.Agent {
  constructor({ socksPort, ...options }) {
    super(options)
    this.socks = { host: "127.0.0.1", port: socksPort, type: 5 }
  }

  createConnection(options, callback) {
    dialSocks(this.socks, options).then((socket) => callback(null, socket), callback)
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
      if (!tor.up()) return reject(new Error("Tor is not connected"))
      const request = (target.protocol === "https:" ? https : http).request(
        target,
        { headers, signal, agent: tor.agentFor(target) },
        (response) => {
          const status = response.statusCode || 0
          if (status >= 300 && status < 400 && response.headers.location) {
            response.resume()
            resolve({ redirect: response.headers.location })
            return
          }
          readCapped(response, bodyLimit, (error, body) => {
            if (error) {
              request.destroy()
              return reject(error)
            }
            const ok = status >= 200 && status < 300
            resolve({ status, ok, json: async () => JSON.parse(body.toString("utf8")) })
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
      target = new URL(answer.redirect, target)
      if (target.protocol !== "https:") throw new Error("redirected off https")
    }
  }
}

/**
 * The `POST /svc/<service>/<group>` forwarder. `services` maps each service name to its policy
 * (`L1_SERVICE` plus its `defaultUpstream`). With `socksPort`, each agent gets its own Tor circuit,
 * and requests are refused while `torUp()` is false. The README lists the full rules.
 *
 * The handler returns true when it took the request; `handle.owns(pathname)` says whether it would.
 */
function createServiceProxy({
  services,
  socksPort = null,
  password = "",
  torUp = () => true,
  // Extra agent options, such as a test CA.
  agentOptions = {},
  maxAgents = MAX_GROUP_AGENTS,
  maxAgeMs = AGENT_MAX_AGE_MS,
  idleMs = AGENT_IDLE_MS,
  deadlineMs = DEADLINE_MS,
  bodyLimit = BODY_LIMIT,
}) {
  // key -> entry. Insertion order is recency order: a use moves the entry to the end.
  const agents = new Map()
  let serial = 0

  // A retired agent takes no new requests and closes once its last one ends.
  const retire = (entry) => {
    if (entry.retired) return
    entry.retired = true
    clearTimeout(entry.ageTimer)
    clearTimeout(entry.idleTimer)
    if (agents.get(entry.key) === entry) agents.delete(entry.key)
    if (entry.inFlight === 0) entry.agent.destroy()
  }

  const release = (entry) => {
    if (--entry.inFlight > 0) return
    if (entry.retired) entry.agent.destroy()
    else entry.idleTimer = setTimeout(() => retire(entry), idleMs).unref()
  }

  const entryFor = (userId, url, viaTor) => {
    const key = `${viaTor ? "tor" : url.protocol}|${userId}`
    let entry = agents.get(key)
    if (entry) {
      agents.delete(key)
      clearTimeout(entry.idleTimer)
    } else {
      const options = { keepAlive: true, ...agentOptions }
      const agent = viaTor
        ? new SocksHttpsAgent({
            ...options,
            socksPort,
            userId,
            password: `${password}#${++serial}`,
          })
        : new (url.protocol === "https:" ? https : http).Agent(options)
      entry = { key, agent, inFlight: 0, retired: false, lastId: 0 }
      entry.ageTimer = setTimeout(() => retire(entry), maxAgeMs).unref()
      if (agents.size >= maxAgents) retire(agents.values().next().value)
    }
    agents.set(key, entry)
    entry.inFlight++
    return entry
  }

  // A service with a `groupHeader` claims every path under `/svc/<service>`, but serves only
  // `/svc/<service>` itself.
  const route = (pathname) => {
    if (!pathname.startsWith(SERVICE_PREFIX)) return null
    const rest = pathname.slice(SERVICE_PREFIX.length)
    const slash = rest.indexOf("/")
    const name = slash < 0 ? rest : rest.slice(0, slash)
    if (!Object.hasOwn(services, name)) return null
    const policy = services[name]
    if (slash < 0 && !policy.groupHeader) return null
    return { name, policy, pathGroup: slash < 0 ? null : rest.slice(slash + 1) }
  }

  const handle = (request, response, pathname) => {
    const target = route(pathname)
    if (!target) return false
    const { name, policy, pathGroup } = target
    const group = policy.groupHeader
      ? pathGroup === null && request.headers[policy.groupHeader]
      : pathGroup
    const limit = policy.bodyLimit ?? bodyLimit
    if (request.method !== "POST") {
      response.writeHead(405, { "Allow": "POST", "Cache-Control": "no-store" })
      response.end()
      return true
    }
    if (typeof group !== "string" || !policy.groupPattern.test(group)) {
      sendText(response, 400, "Bad isolation group")
      return true
    }
    const header = request.headers[policy.upstreamHeader]
    if (header === "default" && !policy.defaultUpstream) {
      sendText(response, 502, "No default upstream")
      return true
    }
    const url = parseUpstream(header === "default" ? policy.defaultUpstream : header)
    if (!url) {
      sendText(response, 400, "Bad upstream")
      return true
    }
    if (Number(request.headers["content-length"]) > limit) {
      sendText(response, 413, "Body too large")
      request.resume()
      return true
    }
    if (socksPort !== null && !torUp()) {
      refuseTorDown(request, response)
      return true
    }

    const headers = { host: url.host, "accept-encoding": "identity" }
    for (const header of policy.requestHeaders) {
      if (request.headers[header] !== undefined) headers[header] = request.headers[header]
    }
    const viaTor = socksPort !== null && url.protocol === "https:"
    const ids = new Map()
    let retries = viaTor ? CIRCUIT_RETRIES : 0
    let entry
    let upstream
    let body = null
    let done = false
    const finish = (statusCode, text) => {
      if (done) return
      done = true
      clearTimeout(deadline)
      release(entry)
      if (statusCode && !response.headersSent) sendText(response, statusCode, text)
      else if (!response.writableEnded) response.destroy()
    }
    const fail = (error) => {
      upstream.destroy()
      // The rest of the body is never read: the 413 closes the connection.
      if (error.tooLarge && !response.headersSent) response.setHeader("Connection", "close")
      finish(error.tooLarge ? 413 : 502, error.tooLarge ? "Body too large" : "Bad gateway")
    }
    // Each attempt numbers the ids from its own agent's sequence.
    const send = () => {
      ids.clear()
      const sent = renumber(body, entry, ids)
      upstream.setHeader("content-length", sent.length)
      upstream.end(sent)
    }
    // The group's circuit failed: close its agent, and resend on a new one while retries last.
    // A resend may repeat a request the upstream ran; a signed tx is still applied once.
    const rotate = () => {
      retire(entry)
      if (retries === 0 || done) return false
      retries--
      release(entry)
      attempt()
      return true
    }

    const attempt = () => {
      entry = entryFor(`${name}/${group}`, url, viaTor)
      let answered = false
      const exchange = (upstream = (url.protocol === "https:" ? https : http).request(
        {
          hostname: url.hostname.replace(/^\[|\]$/g, ""),
          port: url.port || (url.protocol === "https:" ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: "POST",
          headers,
          agent: entry.agent,
        },
        (upstreamResponse) => {
          answered = true
          const status = upstreamResponse.statusCode || 502
          if (status >= 300 && status < 400) {
            upstreamResponse.resume()
            finish(502, "Upstream redirected")
            return
          }
          // An encoded answer would reach the page with the upstream's ids.
          const encoding = upstreamResponse.headers["content-encoding"]
          if (encoding !== undefined && encoding.trim().toLowerCase() !== "identity") {
            upstreamResponse.resume()
            finish(502, "Upstream encoded its answer")
            return
          }
          if (RETRY_STATUSES.has(status) && viaTor && rotate()) {
            upstreamResponse.resume()
            return
          }
          readCapped(upstreamResponse, limit, (error, answerBody) => {
            if (done) return
            if (error) {
              exchange.destroy()
              return finish(502, error.tooLarge ? "Answer too large" : "Bad gateway")
            }
            const answer = restoreIds(answerBody, ids)
            const outHeaders = { "cache-control": "no-store", "content-length": answer.length }
            for (const header of RESPONSE_HEADERS) {
              if (upstreamResponse.headers[header] !== undefined) {
                outHeaders[header] = upstreamResponse.headers[header]
              }
            }
            response.writeHead(status, outHeaders)
            response.end(answer)
            finish(null)
          })
        },
      ))
      exchange.on("error", () => {
        if (done || exchange !== upstream) return
        if (!answered && viaTor && rotate()) return
        finish(502, "Bad gateway")
      })
      if (body) send()
    }

    const deadline = setTimeout(() => {
      finish(504, "Upstream timed out")
      upstream.destroy()
    }, policy.deadlineMs ?? deadlineMs)
    // The page went away: stop the upstream exchange with it.
    response.on("close", () => {
      if (response.writableFinished) return
      finish(null)
      upstream.destroy()
    })

    attempt()
    readCapped(request, limit, (error, read) => {
      if (error) return fail(error)
      if (done) return
      body = read
      send()
    })
    return true
  }

  handle.owns = (pathname) => route(pathname) !== null
  handle.destroy = () => {
    for (const entry of agents.values()) {
      clearTimeout(entry.ageTimer)
      clearTimeout(entry.idleTimer)
      entry.agent.destroy()
    }
    agents.clear()
  }
  return handle
}

module.exports = {
  L1_SERVICE,
  NODE_SERVICE,
  createServiceProxy,
  createTorRoute,
  torFetch,
  matchProxy,
  parseUpstream,
  proxyRequest,
  upstreamPathFor,
}
