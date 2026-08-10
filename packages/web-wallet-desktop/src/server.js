"use strict"

const crypto = require("node:crypto")
const fs = require("node:fs")
const https = require("node:https")
const path = require("node:path")
const { pipeline } = require("node:stream")
const { matchProxy, proxyRequest } = require("./proxy")

const SETTINGS_PATH = "/desktop-settings"
const REGISTRY_PROXY_PREFIX = "/svc/registry"
const SETTINGS_BODY_LIMIT = 10_240

const MIME_TYPES = Object.freeze({
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
})

function isWithinRoot(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
}

function resolveRequestPath(webRoot, pathname) {
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }

  const relativePath = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "")
  const resolved = path.resolve(webRoot, relativePath)
  return isWithinRoot(path.resolve(webRoot), resolved) ? resolved : null
}

// crossOriginIsolated (COOP+COEP) is required: SharedArrayBuffer → threaded bb.js proving.
// Same pair the deployment serves via vercel.json.
function baseHeaders(filePath, contentSecurityPolicy) {
  const headers = {
    "Content-Type": MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream",
    "Cache-Control": "no-store",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  }
  if (contentSecurityPolicy) {
    headers["Content-Security-Policy"] = contentSecurityPolicy
  }
  return headers
}

// `<` escaped so an injected value can never terminate the script element.
function endpointsScriptTag(endpoints) {
  const json = JSON.stringify(endpoints).replaceAll("<", "\\u003c")
  return `<script>window.__ZKMONEY_ENDPOINTS__ = Object.freeze(${json})</script>`
}

// index.html is the one file served buffered instead of streamed: the runtime
// endpoint overrides ride in as an inline script ahead of the module scripts
// (which are deferred, so the global is set before the wallet's config loads).
function sendIndexHtml(request, response, filePath, contentSecurityPolicy, injectEndpoints) {
  fs.readFile(filePath, (error, contents) => {
    if (error) {
      response.writeHead(error.code === "ENOENT" ? 404 : 500, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      })
      response.end(error.code === "ENOENT" ? "Not found" : "Internal error")
      return
    }
    let body = contents
    const endpoints = injectEndpoints ? injectEndpoints() : null
    if (endpoints && Object.keys(endpoints).length > 0) {
      const html = contents.toString("utf8")
      const headIndex = html.indexOf("<head>")
      if (headIndex !== -1) {
        const insertAt = headIndex + "<head>".length
        body = Buffer.from(
          html.slice(0, insertAt) + endpointsScriptTag(endpoints) + html.slice(insertAt),
          "utf8",
        )
      }
    }
    const headers = baseHeaders(filePath, contentSecurityPolicy)
    headers["Content-Length"] = body.length
    response.writeHead(200, headers)
    response.end(request.method === "HEAD" ? undefined : body)
  })
}

function sendJson(response, statusCode, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  })
  response.end(body)
}

function readJsonBody(request, limit = SETTINGS_BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on("data", (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error("Body too large"))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"))
      } catch {
        reject(new Error("Body is not valid JSON"))
      }
    })
    request.on("error", reject)
  })
}

function tokenMatches(expected, provided) {
  if (typeof provided !== "string" || typeof expected !== "string") return false
  const expectedBuffer = Buffer.from(expected)
  const providedBuffer = Buffer.from(provided)
  return (
    expectedBuffer.length === providedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, providedBuffer)
  )
}

// The registry-of-last-resort: serves the bundled snapshot of the address-registry
// document when the live registry is unreachable. GET /svc/registry/addresses/<name>
// only; <name> is whitelisted, never path-resolved.
function serveRegistrySnapshot(snapshotDir, pathname, request, response) {
  const match = /^\/svc\/registry\/addresses\/([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(pathname)
  const filePath = match ? path.join(snapshotDir, match[1]) : null
  if (
    request.method !== "GET" ||
    !filePath ||
    !fs.existsSync(filePath) ||
    !fs.statSync(filePath).isFile()
  ) {
    response.writeHead(502, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    })
    response.end("Registry unreachable and no bundled snapshot for this path")
    return
  }
  const body = fs.readFileSync(filePath)
  response.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": body.length,
    "X-Zkmoney-Registry-Fallback": "snapshot",
  })
  response.end(body)
}

function handleSettingsRoute(request, response, pathname, settings, contentSecurityPolicy) {
  if (pathname === SETTINGS_PATH && ["GET", "HEAD"].includes(request.method || "GET")) {
    const body = Buffer.from(settings.renderPage(), "utf8")
    const headers = baseHeaders("settings.html", contentSecurityPolicy)
    headers["Content-Length"] = body.length
    response.writeHead(200, headers)
    response.end(request.method === "HEAD" ? undefined : body)
    return true
  }

  const action = { [`${SETTINGS_PATH}/save`]: "save", [`${SETTINGS_PATH}/relaunch`]: "relaunch" }[
    pathname
  ]
  if (!action) return false
  if (request.method !== "POST") {
    response.writeHead(405, { Allow: "POST" })
    response.end()
    return true
  }
  void (async () => {
    let body
    try {
      body = await readJsonBody(request)
    } catch (error) {
      sendJson(response, 400, { error: error.message })
      return
    }
    if (!tokenMatches(settings.token, body.token)) {
      sendJson(response, 403, { error: "Invalid settings token — reopen the settings page" })
      return
    }
    try {
      if (action === "save") {
        await settings.save(body)
      } else {
        settings.relaunch()
      }
      sendJson(response, 200, { ok: true })
    } catch (error) {
      sendJson(response, 400, { error: error.message })
    }
  })()
  return true
}

function sendFile(request, response, filePath, contentSecurityPolicy) {
  fs.stat(filePath, (statError, stats) => {
    if (statError || !stats.isFile()) {
      response.writeHead(statError && statError.code !== "ENOENT" ? 500 : 404, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      })
      response.end(statError && statError.code !== "ENOENT" ? "Internal error" : "Not found")
      return
    }

    const headers = baseHeaders(filePath, contentSecurityPolicy)
    headers["Content-Length"] = stats.size
    response.writeHead(200, headers)

    if (request.method === "HEAD") {
      response.end()
      return
    }

    // Streamed, not buffered — the bundle carries multi-MB wasm files.
    pipeline(fs.createReadStream(filePath), response, () => {})
  })
}

function createLocalHttpsServer({
  hostname,
  webRoot,
  certPem,
  keyPem,
  contentSecurityPolicy = null,
  spaFallback = true,
  proxies = {},
  // () => object | null — endpoint overrides injected into index.html per request.
  injectEndpoints = null,
  // Directory holding the bundled registry snapshot (null = no fallback).
  registrySnapshotDir = null,
  // { token, renderPage, save, relaunch } — enables the /desktop-settings routes.
  settings = null,
  // Launcher-shipped static files (favicon, the Sen font for the settings page):
  // urlPath -> { filePath, contentType }. A same-path file in the web root wins.
  launcherAssets = {},
}) {
  const root = path.resolve(webRoot)
  const launcherAssetCache = new Map()
  const launcherAsset = (urlPath) => {
    if (!launcherAssetCache.has(urlPath)) {
      try {
        launcherAssetCache.set(urlPath, fs.readFileSync(launcherAssets[urlPath].filePath))
      } catch {
        launcherAssetCache.set(urlPath, null)
      }
    }
    return launcherAssetCache.get(urlPath)
  }

  const server = https.createServer({ cert: certPem, key: keyPem }, (request, response) => {
    if (!request.url) {
      response.writeHead(400)
      response.end("Bad request")
      return
    }

    let requestUrl
    try {
      requestUrl = new URL(request.url, `https://${hostname}`)
    } catch {
      response.writeHead(400)
      response.end("Bad request")
      return
    }

    if (
      settings &&
      handleSettingsRoute(request, response, requestUrl.pathname, settings, contentSecurityPolicy)
    ) {
      return
    }

    // Proxied prefixes accept any method and must win over the SPA fallback
    // (same ordering as the vercel.json rewrites).
    const proxyMatch = matchProxy(requestUrl.pathname, proxies)
    if (proxyMatch) {
      const withFallback =
        registrySnapshotDir && proxyMatch.prefix === REGISTRY_PROXY_PREFIX
          ? {
              ...proxyMatch,
              fallback: (req, res) =>
                serveRegistrySnapshot(registrySnapshotDir, requestUrl.pathname, req, res),
            }
          : proxyMatch
      proxyRequest(request, response, withFallback)
      return
    }

    if (!["GET", "HEAD"].includes(request.method || "GET")) {
      response.writeHead(405, { Allow: "GET, HEAD" })
      response.end()
      return
    }

    const filePath = resolveRequestPath(root, requestUrl.pathname)
    if (!filePath) {
      response.writeHead(403)
      response.end("Forbidden")
      return
    }

    const indexPath = path.join(root, "index.html")

    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      if (filePath === indexPath) {
        sendIndexHtml(request, response, filePath, contentSecurityPolicy, injectEndpoints)
      } else {
        sendFile(request, response, filePath, contentSecurityPolicy)
      }
      return
    }

    if (launcherAssets[requestUrl.pathname]) {
      const body = launcherAsset(requestUrl.pathname)
      if (body) {
        response.writeHead(200, {
          "Content-Type": launcherAssets[requestUrl.pathname].contentType,
          "Cache-Control": "no-store",
          "Content-Length": body.length,
        })
        response.end(request.method === "HEAD" ? undefined : body)
        return
      }
    }

    // A missing asset (or any extensioned path) must 404, never fall back: index.html
    // served where sqlite3.wasm was expected hangs the PXE boot forever.
    const looksLikeFile =
      requestUrl.pathname.startsWith("/assets/") || path.extname(requestUrl.pathname) !== ""

    if (spaFallback && !looksLikeFile) {
      if (fs.existsSync(indexPath)) {
        sendIndexHtml(request, response, indexPath, contentSecurityPolicy, injectEndpoints)
        return
      }
    }

    response.writeHead(404, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    })
    response.end("Not found")
  })

  return server
}

function listenOnLoopback(server, port = 0) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error)
    server.once("error", onError)
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError)
      const address = server.address()
      if (!address || typeof address === "string") {
        reject(new Error("Unable to determine loopback server port"))
        return
      }
      resolve(address.port)
    })
  })
}

module.exports = {
  createLocalHttpsServer,
  isWithinRoot,
  listenOnLoopback,
  resolveRequestPath,
}
