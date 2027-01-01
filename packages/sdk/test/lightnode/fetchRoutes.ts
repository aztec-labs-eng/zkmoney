// In-process URLs. Code under test dials a URL (viem's http transport, Aztec's JSON-RPC client and plain
// fetch all go through globalThis.fetch), so a routed origin answers from a handler in this process: no port is
// opened and nothing is left to close. A browser's requests reach the same handlers through `dispatch`.
import { span } from "./spans.js"

/** Answers one request in this process. */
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

/** A JSON-RPC body handler as an {@link HttpHandler}. */
export const jsonRpcHandler =
  (handler: JsonRpcHandler): HttpHandler =>
  async (request) => {
    const reply = await handler(await request.text())
    return new Response(reply.body, {
      status: reply.status,
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
    })
  }

/** Routes a new origin, named after `name`, to a JSON-RPC `handler`, and returns it. */
export async function route(name: string, handler: JsonRpcHandler): Promise<string> {
  const timed: JsonRpcHandler = (body) => span(`rpc.${name}`, () => handler(body))
  const origin = `http://${name}-${Math.random().toString(16).slice(2, 10)}.lightnode.invalid`
  routeOrigin(origin, jsonRpcHandler(timed))
  return origin
}

/** Routes `origin` (one in-process service) to `handler`; returns the unroute. */
export function routeOrigin(origin: string, handler: HttpHandler): () => void {
  install()
  if (routes.has(origin)) throw new Error(`${origin} is already routed`)
  routes.set(origin, handler)
  return () => {
    if (routes.get(origin) === handler) routes.delete(origin)
  }
}

export const unroute = (origin: string) => routes.delete(origin)

/** The handler's answer to `request` when its origin is routed in this process, else undefined. */
export function dispatch(request: Request): Promise<Response> | undefined {
  return routes.get(new URL(request.url).origin)?.(request)
}
