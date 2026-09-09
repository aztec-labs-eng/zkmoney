/**
 * A place for DUE to deliver a signed webhook when the thing that needs it is a Chrome extension.
 *
 * DUE signs its webhook and posts it to a URL. An extension has no URL, and the events API records
 * `eventData` but neither the raw body nor the signature, so a delivery that is not caught cannot
 * be recovered afterwards - and the signature is the whole point, because the payout circuit proves
 * over exactly the bytes DUE signed.
 *
 * So this catches deliveries and hands them back. It is deliberately the dumbest thing that can:
 * it stores the request body and the `X-Webhook-Signature` header verbatim, and serves them to
 * anyone who asks by transfer id. It verifies no signature, parses no JSON and holds no key. It
 * cannot, because the bytes it stores are the bytes the proof is over: re-serialising a parsed body
 * changes what was signed, so anything clever here breaks the thing it is here to carry.
 *
 * That means a blob served from here is untrusted. The extension re-verifies Ed25519 against DUE's
 * registered public key before reading a byte of it, so a forged blob is refused there rather than
 * here, and the sink is worth no more trust than the tunnel in front of it.
 *
 * A transfer id is matched as a literal substring of the stored bytes, which is the one lookup that
 * needs no parser. A body that merely mentions the id is served and then fails the real rule.
 *
 * Local only, for a demo behind a tunnel. See README.md.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"

export const DEFAULT_PORT = 8099

/** DUE's signature header, lowercased the way node delivers it. */
export const SIGNATURE_HEADER = "x-webhook-signature"

/** Enough for a transfer event an order of magnitude larger than any DUE sends. */
export const MAX_BODY_BYTES = 64 * 1024

/** A demo box should not grow without bound. Oldest deliveries fall off the back. */
export const MAX_DELIVERIES = 500

/** What a transfer id may contain, so a lookup cannot smuggle a pattern into the scan. */
const TRANSFER_ID = /^[A-Za-z0-9_-]{1,64}$/

/** One delivery, kept as it arrived. */
export interface DueDelivery {
  /** Exactly the bytes DUE signed. */
  rawBody: string
  /** Hex `X-Webhook-Signature`, or null when the request carried none. */
  signature: string | null
  receivedAt: string
}

export interface DueSink {
  server: Server
  /** Newest first, which is the order a poller wants. */
  deliveries(transferId?: string): DueDelivery[]
  port(): number
  close(): Promise<void>
}

/**
 * `POST /webhooks/due` stores a delivery, `GET /deliveries/:transferId` returns the ones whose
 * bytes contain that id, `GET /deliveries` returns everything, `GET /health` says it is up.
 */
export function createDueSink(): DueSink {
  const store: DueDelivery[] = []

  const server = createServer((request, response) => {
    void handle(store, request, response).catch(() =>
      reply(response, 500, { error: "sink failed" }),
    )
  })

  return {
    server,
    deliveries: (transferId?: string) => select(store, transferId),
    port: () => {
      const address = server.address()
      if (address === null || typeof address === "string") throw new Error("sink is not listening")
      return address.port
    },
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  }
}

function select(store: DueDelivery[], transferId?: string): DueDelivery[] {
  const found = transferId ? store.filter((d) => d.rawBody.includes(transferId)) : [...store]
  return found.reverse()
}

async function handle(
  store: DueDelivery[],
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  // The poller is an extension page, so it arrives cross-origin. Nothing here is worth protecting:
  // every stored blob is public bytes that are refused unless DUE's signature covers them.
  response.setHeader("access-control-allow-origin", "*")
  response.setHeader("access-control-allow-headers", "content-type")

  const url = new URL(request.url ?? "/", "http://sink.local")
  const path = url.pathname.replace(/\/+$/, "") || "/"

  if (request.method === "OPTIONS") return reply(response, 204, null)

  if (request.method === "POST" && path === "/webhooks/due") {
    const rawBody = await readBody(request)
    if (rawBody === null) return reply(response, 413, { error: "body is over the sink's limit" })
    const header = request.headers[SIGNATURE_HEADER]
    store.push({
      rawBody,
      signature: typeof header === "string" ? header : null,
      receivedAt: new Date().toISOString(),
    })
    if (store.length > MAX_DELIVERIES) store.splice(0, store.length - MAX_DELIVERIES)
    // DUE marks a delivery failed on anything but a 2xx and retries with a fresh signature.
    return reply(response, 200, { stored: store.length })
  }

  if (request.method === "GET" && path === "/deliveries") {
    return reply(response, 200, { deliveries: select(store) })
  }

  if (request.method === "GET" && path.startsWith("/deliveries/")) {
    const transferId = decodeURIComponent(path.slice("/deliveries/".length))
    if (!TRANSFER_ID.test(transferId)) return reply(response, 400, { error: "not a transfer id" })
    return reply(response, 200, { deliveries: select(store, transferId) })
  }

  if (request.method === "GET" && path === "/health") return reply(response, 200, { ok: true })

  reply(response, 404, { error: "no such route" })
}

/**
 * Null once the request runs past the limit. The rest is drained rather than the socket destroyed,
 * so the sender reads the refusal instead of a dropped connection.
 */
function readBody(request: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let chunks: Buffer[] | null = []
    let size = 0
    request.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) chunks = null
      chunks?.push(chunk)
    })
    request.on("end", () =>
      resolve(chunks === null ? null : Buffer.concat(chunks).toString("utf8")),
    )
    request.on("error", reject)
  })
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  if (body === null) {
    response.writeHead(status).end()
    return
  }
  const json = JSON.stringify(body)
  response.writeHead(status, { "content-type": "application/json" }).end(json)
}

/** `npx tsx due-sink/sink.ts` from `packages/backend`. */
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const sink = createDueSink()
  const port = Number(process.env.DUE_SINK_PORT ?? DEFAULT_PORT)
  sink.server.listen(port, () => {
    console.log(`due-sink listening on http://localhost:${port}`)
    console.log(`  POST /webhooks/due            store a delivery`)
    console.log(`  GET  /deliveries/<transferId> read it back`)
  })
}
