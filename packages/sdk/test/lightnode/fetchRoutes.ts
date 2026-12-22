import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { span } from "./spans.js"

export type HttpHandler = (request: Request) => Promise<Response>
type JsonRpcHandler = (body: string) => Promise<{ status: number; body: string }>

const routes = new Map<string, HttpHandler>()
let realFetch: typeof fetch | undefined

function install() {
  if (realFetch) return
  realFetch = globalThis.fetch
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const handler = routes.get(new URL(url).origin)
    if (!handler) return realFetch!(input, init)
    return handler(new Request(input, init))
  }
}

export const jsonRpcHandler =
  (handler: JsonRpcHandler): HttpHandler =>
  async (request) => {
    const reply = await handler(await request.text())
    return new Response(reply.body, {
      status: reply.status,
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
    })
  }

export async function route(name: string, handler: JsonRpcHandler): Promise<string> {
  const timed: JsonRpcHandler = (body) => span(`rpc.${name}`, () => handler(body))
  const origin = process.env.LIGHT_NODE_HTTP
    ? await serve(timed)
    : `http://${name}-${Math.random().toString(16).slice(2, 10)}.lightnode.invalid`
  routeOrigin(origin, jsonRpcHandler(timed))
  return origin
}

async function serve(handler: JsonRpcHandler): Promise<string> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      void handler(Buffer.concat(chunks).toString("utf8")).then(
        (reply) =>
          response.writeHead(reply.status, { "content-type": "application/json" }).end(reply.body),
        (err: unknown) => response.writeHead(500).end(String(err)),
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  server.unref()
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

export function routeOrigin(origin: string, handler: HttpHandler): () => void {
  install()
  if (routes.has(origin)) throw new Error(`${origin} is already routed`)
  routes.set(origin, handler)
  return () => {
    if (routes.get(origin) === handler) routes.delete(origin)
  }
}

export const unroute = (origin: string) => routes.delete(origin)

export function dispatch(request: Request): Promise<Response> | undefined {
  return routes.get(new URL(request.url).origin)?.(request)
}
