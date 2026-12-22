import http, { type IncomingMessage, type ServerResponse } from "node:http"
import inject from "light-my-request"
import { routeOrigin, type HttpHandler } from "../../../../sdk/test/lightnode/fetchRoutes.js"

export const VIRTUAL_HOST = /\.e2e\.invalid$/

type Listener = (req: IncomingMessage, res: ServerResponse) => void

export function nodeHandler(listener: Listener): HttpHandler {
  return async (request) => {
    const url = new URL(request.url)
    const payload =
      request.method === "GET" || request.method === "HEAD"
        ? undefined
        : Buffer.from(await request.arrayBuffer())
    const reply = await inject(listener as never, {
      method: request.method as never,
      url: `${url.pathname}${url.search}`,
      headers: { ...Object.fromEntries(request.headers), host: url.host },
      payload,
    })
    const headers = new Headers()
    for (const [name, value] of Object.entries(reply.headers)) {
      if (value === undefined) continue
      for (const one of Array.isArray(value) ? value : [value]) headers.append(name, String(one))
    }
    const body = reply.statusCode === 204 || reply.statusCode === 304 ? null : reply.rawPayload
    return new Response(body, { status: reply.statusCode, headers })
  }
}

let installed = false

export function installVirtualListen(): void {
  if (installed) return
  installed = true
  const listen = http.Server.prototype.listen
  http.Server.prototype.listen = function (this: http.Server, ...args: unknown[]) {
    return listenOn(this, listen, args)
  } as never
}

function listenOn(
  server: http.Server,
  listen: typeof http.Server.prototype.listen,
  args: unknown[],
): http.Server {
  const options =
    typeof args[0] === "object" && args[0] !== null ? (args[0] as { host?: string }) : undefined
  const host = options?.host ?? (typeof args[1] === "string" ? args[1] : undefined)
  if (!host || !VIRTUAL_HOST.test(host)) return listen.apply(server, args as never)
  const callback = args.find((arg) => typeof arg === "function") as (() => void) | undefined
  const unroute = routeOrigin(
    `http://${host}`,
    nodeHandler((req, res) => server.emit("request", req, res)),
  )
  server.address = () => ({ address: host, family: "IPv4", port: 80 })
  server.close = function (this: http.Server, done?: (err?: Error) => void) {
    unroute()
    queueMicrotask(() => {
      server.emit("close")
      done?.()
    })
    return server
  } as never
  queueMicrotask(() => {
    server.emit("listening")
    callback?.()
  })
  return server
}
