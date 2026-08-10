"use strict"

const fs = require("node:fs")
const https = require("node:https")
const path = require("node:path")
const { pipeline } = require("node:stream")
const { matchProxy, proxyRequest } = require("./proxy")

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
}) {
  const root = path.resolve(webRoot)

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

    // Proxied prefixes accept any method and must win over the SPA fallback
    // (same ordering as the vercel.json rewrites).
    const proxyMatch = matchProxy(requestUrl.pathname, proxies)
    if (proxyMatch) {
      proxyRequest(request, response, proxyMatch)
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

    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      sendFile(request, response, filePath, contentSecurityPolicy)
      return
    }

    // A missing asset (or any extensioned path) must 404, never fall back: index.html
    // served where sqlite3.wasm was expected hangs the PXE boot forever.
    const looksLikeFile =
      requestUrl.pathname.startsWith("/assets/") || path.extname(requestUrl.pathname) !== ""

    if (spaFallback && !looksLikeFile) {
      const fallbackPath = path.join(root, "index.html")
      if (fs.existsSync(fallbackPath)) {
        sendFile(request, response, fallbackPath, contentSecurityPolicy)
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
