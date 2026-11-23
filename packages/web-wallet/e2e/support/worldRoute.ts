/**
 * A route's request answered by the E2E world in this process (support/test.ts), for helpers that forward a
 * request and edit the reply. A placeholder origin (`*.e2e.invalid`) has no network to fetch from, so forwarding goes
 * to the world's in-process handler instead; anything else is fetched as Playwright would.
 */
import { existsSync, readFileSync, statSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { dirname, extname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Route } from "@playwright/test"
import { dispatch } from "../../../sdk/test/lightnode/fetchRoutes"

/** The world's answer to `route`'s request, or undefined when no world in this process serves its origin. */
export async function worldResponse(
  route: Route,
  url = route.request().url(),
): Promise<Response | undefined> {
  const request = route.request()
  const body = request.postDataBuffer()
  return dispatch(
    new Request(url, {
      method: request.method(),
      headers: await request.allHeaders(),
      body: body && request.method() !== "GET" && request.method() !== "HEAD" ? body : undefined,
    }),
  )
}

/** The wallet page is cross-origin isolated, so every placeholder answers as a CORS-open service would. */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
  "cross-origin-resource-policy": "cross-origin",
}

/** Answers `route` from the world in this process; an origin no world serves fails as DNS would. */
export const fulfillFromWorld = (route: Route): Promise<void> =>
  fulfillAt(route, route.request().url())

/** Answers `route` with the world's reply to its request sent to `url`. */
async function fulfillAt(route: Route, url: string): Promise<void> {
  if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS })
  const response = await worldResponse(route, url)
  if (!response) return route.abort("namenotresolved")
  const body = Buffer.from(await response.arrayBuffer())
  try {
    await route.fulfill({
      status: response.status,
      headers: { ...Object.fromEntries(response.headers), ...CORS },
      body,
    })
  } catch (err) {
    // The page reloaded or closed while the world computed its reply; the request it made is gone.
    if (!(err instanceof Error && /already handled|been closed/.test(err.message))) throw err
  }
}

const WALLET = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".gz": "application/gzip",
}

/** Each file read once per process. */
const bodies = new Map<string, Buffer>()
const distBody = (file: string): Buffer =>
  bodies.get(file) ?? bodies.set(file, readFileSync(file)).get(file)!

/**
 * The wallet built into `distDir` on a free port, as `vite preview` serves it: its isolation headers, index.html for
 * app routes. A server, not a route: a routed response crosses the DevTools protocol base64-encoded, a bundle's every
 * file, which a busy host stretches to seconds per page. Resolves to its origin (localhost, a secure context for
 * passkeys) and its close.
 */
export async function serveDist(
  distDir = "dist",
): Promise<{ origin: string; close: () => Promise<void> }> {
  const DIST = resolve(WALLET, distDir)
  if (!existsSync(join(DIST, "index.html"))) {
    throw new Error(
      `no wallet build in ${DIST}: run \`make wallet-dist ${
        distDir === "dist" ? "" : "wallet-dist-ohttp"
      }\``,
    )
  }
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname)
    let file = resolve(DIST, `.${path}`)
    if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory())
      file = join(DIST, "index.html")
    res.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-embedder-policy": "require-corp",
    })
    res.end(distBody(file))
  })
  // Node drops an idle keep-alive connection after 5s, and a page that reuses one as it closes fails its request (a
  // lazily imported chunk, which the page never retries). The browser closes its own idle connections.
  server.keepAliveTimeout = 0
  // Every address, so `localhost` answers on IPv6 and IPv4 alike; the port the system picks, so servers side by side
  // never collide.
  await new Promise<void>((done) => server.listen(0, done))
  const { port } = server.address() as AddressInfo
  return {
    origin: `http://localhost:${port}`,
    close: () => new Promise((done) => server.close(() => done())),
  }
}

/** The same-origin service paths vite's proxy serves (vite.config.ts `backendProxies`), from their placeholders. */
export async function fulfillService(route: Route): Promise<void> {
  const url = new URL(route.request().url())
  const service = /^\/svc\/(account|enclave)(\/.*)?$/.exec(url.pathname)
  if (service)
    return fulfillAt(route, `http://${service[1]}.e2e.invalid${service[2] ?? "/"}${url.search}`)
  return route.fulfill({ status: 502, body: "no such service in a world" })
}

/** What `route.fetch()` gives a helper (status, headers, json), from the world when it serves the origin. */
export async function forwardRoute(route: Route): Promise<{
  status(): number
  headers(): Record<string, string>
  json(): Promise<unknown>
}> {
  const response = await worldResponse(route)
  if (!response) return route.fetch()
  const text = await response.text()
  return {
    status: () => response.status,
    headers: () => Object.fromEntries(response.headers),
    json: async () => JSON.parse(text),
  }
}
