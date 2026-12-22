import { existsSync, readFileSync, statSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { dirname, extname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Route } from "@playwright/test"
import { dispatch } from "../../../sdk/test/lightnode/fetchRoutes"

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

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
  "cross-origin-resource-policy": "cross-origin",
}

export const fulfillFromWorld = (route: Route): Promise<void> =>
  fulfillAt(route, route.request().url())

async function fulfillAt(route: Route, url: string): Promise<void> {
  if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS })
  try {
    const response = await worldResponse(route, url)
    if (!response) return await route.abort("namenotresolved")
    const body = Buffer.from(await response.arrayBuffer())
    await route.fulfill({
      status: response.status,
      headers: { ...Object.fromEntries(response.headers), ...CORS },
      body,
    })
  } catch (err) {
    if (!(err instanceof Error && /already handled|been closed/.test(err.message))) throw err
  }
}

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist")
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

const bodies = new Map<string, Buffer>()
const distBody = (file: string): Buffer =>
  bodies.get(file) ?? bodies.set(file, readFileSync(file)).get(file)!

export async function serveDist(): Promise<{ origin: string; close: () => Promise<void> }> {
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
  server.keepAliveTimeout = 0
  await new Promise<void>((done) => server.listen(0, done))
  const { port } = server.address() as AddressInfo
  return {
    origin: `http://localhost:${port}`,
    close: () => new Promise((done) => server.close(() => done())),
  }
}

export async function fulfillService(route: Route): Promise<void> {
  const url = new URL(route.request().url())
  const service = /^\/svc\/(account|enclave)(\/.*)?$/.exec(url.pathname)
  if (service)
    return fulfillAt(route, `http://${service[1]}.e2e.invalid${service[2] ?? "/"}${url.search}`)
  return route.fulfill({ status: 502, body: "no such service in a world" })
}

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
