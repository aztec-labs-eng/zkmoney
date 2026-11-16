import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http"
import type { AddressInfo } from "node:net"
import {
  type BhttpRequest,
  type BhttpResponse,
  MEDIA_TYPE_REQUEST,
  decodeResponse,
  encapsulateRequest,
  encodeRequest,
  parseKeyConfigs,
} from "@obsidion/ohttp"
import { afterEach } from "vitest"
import type { Limits } from "../src/budget.js"
import { parseTargets } from "../src/config.js"
import { createGateway, createGatewayServer } from "../src/gateway.js"
import { loadKeys } from "../src/keys.js"
import { MinuteLog } from "../src/log.js"

export const SEED = "11".repeat(32)
export const NEXT_SEED = "22".repeat(32)

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((s) => {
      s.closeAllConnections()
      return new Promise((resolve) => s.close(resolve))
    }),
  )
})

async function listen(server: Server): Promise<string> {
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

export interface Seen {
  readonly method: string
  readonly url: string
  readonly headers: IncomingMessage["headers"]
  readonly body: Buffer
}

/** A loopback upstream that records each request and answers with `handler`. */
export async function startUpstream(
  handler: (req: Seen, res: ServerResponse) => unknown,
): Promise<{ origin: string; seen: Seen[] }> {
  const seen: Seen[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", (c: Buffer) => chunks.push(c))
    req.on("end", () => {
      const s = {
        method: req.method!,
        url: req.url!,
        headers: req.headers,
        body: Buffer.concat(chunks),
      }
      seen.push(s)
      void handler(s, res)
    })
  })
  return { origin: await listen(server), seen }
}

/** An origin nothing listens on, so a request to it is refused. */
export async function closedOrigin(): Promise<string> {
  const server = createServer()
  const origin = await listen(server)
  servers.splice(servers.indexOf(server), 1)
  await new Promise((resolve) => server.close(resolve))
  return origin
}

/** A target as `TARGETS` holds it, with permissive limits. */
export function target(
  name: string,
  upstream: string | { env: string },
  extra: Record<string, unknown> = {},
) {
  return {
    name,
    origin: `https://${name}.example`,
    upstream,
    routes: [{ method: "POST", path: "/" }],
    maxRequestBytes: 65536,
    maxResponseBytes: 65536,
    timeoutMs: 2000,
    concurrency: 8,
    ...extra,
  }
}

export interface Gateway {
  readonly url: string
  /** Lines written so far; `log.flush()` writes the open minute. */
  readonly logs: string[]
  readonly log: MinuteLog
}

export const LIMITS: Limits = {
  memoryBudgetBytes: 64 * 1024 * 1024,
  maxInFlight: 64,
  maxConnections: 64,
}

/** The minute the gateway's clock stays in unless a test moves it. */
export const MINUTE_START = Date.UTC(2026, 10, 10, 12, 34)

export async function startGateway(
  targets: unknown[],
  {
    env = {},
    next,
    limits = LIMITS,
    now = () => MINUTE_START + 1234,
    fetchImpl,
  }: {
    env?: Record<string, string>
    next?: string
    limits?: Partial<Limits>
    now?: () => number
    fetchImpl?: typeof fetch
  } = {},
): Promise<Gateway> {
  const logs: string[] = []
  const log = new MinuteLog("test", (line) => logs.push(line), now)
  const full = { ...LIMITS, ...limits }
  const app = createGateway({
    keys: await loadKeys(SEED, next),
    targets: parseTargets(JSON.stringify(targets), env),
    limits: full,
    log: log.record,
    now,
    ...(fetchImpl ? { fetchImpl } : {}),
  })
  return { url: await listen(createGatewayServer(app, full)), logs, log }
}

export async function keyList(gateway: Gateway) {
  const res = await fetch(`${gateway.url}/ohttp-keys`)
  return parseKeyConfigs(new Uint8Array(await res.arrayBuffer()))
}

export function request(origin: string, extra: Partial<BhttpRequest> = {}): BhttpRequest {
  const url = new URL(origin)
  return {
    method: "POST",
    scheme: url.protocol.slice(0, -1),
    authority: url.host,
    path: "/",
    headers: [["content-type", "application/json"]],
    content: new TextEncoder().encode('{"jsonrpc":"2.0","id":4242,"method":"node_getBlockNumber"}'),
    trailers: [],
    ...extra,
  }
}

export interface Sent {
  readonly status: number
  readonly contentType: string | null
  readonly sealedBytes: number
  readonly response?: BhttpResponse
  readonly text: string
}

/** Seals `bhttp` to the gateway's first key (or `keyIndex`), posts it, and opens the answer. */
export async function send(
  gateway: Gateway,
  bhttp: BhttpRequest,
  keyIndex = 0,
  path = "/gateway",
): Promise<Sent> {
  const config = (await keyList(gateway))[keyIndex]!
  const sealed = await encapsulateRequest(config, encodeRequest(bhttp))
  return post(gateway, sealed.encapsulated, path, async (bytes) =>
    decodeResponse(await sealed.openResponse(bytes)),
  )
}

export async function post(
  gateway: Gateway,
  body: Uint8Array,
  path = "/gateway",
  open?: (bytes: Uint8Array) => Promise<BhttpResponse>,
): Promise<Sent> {
  const res = await fetch(`${gateway.url}${path}`, {
    method: "POST",
    headers: { "content-type": MEDIA_TYPE_REQUEST },
    body,
  })
  const bytes = new Uint8Array(await res.arrayBuffer())
  const opened = res.status === 200 && open ? await open(bytes) : undefined
  return {
    status: res.status,
    contentType: res.headers.get("content-type"),
    sealedBytes: bytes.length,
    response: opened,
    text: new TextDecoder().decode(bytes),
  }
}

export const text = (r: BhttpResponse | undefined) => new TextDecoder().decode(r?.content)
