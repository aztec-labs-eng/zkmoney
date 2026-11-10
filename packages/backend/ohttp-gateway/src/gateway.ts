import express, { type Express, type NextFunction, type Request, type Response } from "express"
import {
  DEFAULT_PADDING_BUCKETS,
  ENCAPSULATED_REQUEST_OVERHEAD,
  MEDIA_TYPE_KEYS,
  MEDIA_TYPE_REQUEST,
  MEDIA_TYPE_RESPONSE,
  OhttpError,
  decapsulateRequest,
  decodeRequest,
  encodeResponse,
  type BhttpRequest,
  type GatewayRequest,
} from "@obsidion/ohttp"
import type { Target } from "./config.js"
import { Admission, type Forwarded, forward, matchTarget, refusal } from "./forward.js"
import type { GatewayKeys } from "./keys.js"
import type { GatewayEvent, GatewayLog } from "./log.js"

export interface GatewayOptions {
  readonly keys: GatewayKeys
  readonly targets: readonly Target[]
  readonly log: GatewayLog
  /** The fetch that reaches the targets. */
  readonly fetchImpl?: typeof fetch
}

/** Room for the request line and fields beside the largest content a target takes. */
const FIELD_ALLOWANCE = 16 * 1024

/** The size a client pads `length` to, as the codec does. */
function padded(length: number): number {
  const largest = DEFAULT_PADDING_BUCKETS[DEFAULT_PADDING_BUCKETS.length - 1]!
  return DEFAULT_PADDING_BUCKETS.find((b) => b >= length) ?? Math.ceil(length / largest) * largest
}

/** The largest `message/ohttp-req` body any target could need; a larger one is refused unread. */
export function maxEncapsulatedRequest(targets: readonly Target[]): number {
  const content = Math.max(...targets.map((t) => t.maxRequestBytes))
  return padded(content + FIELD_ALLOWANCE) + ENCAPSULATED_REQUEST_OVERHEAD
}

/** RFC 9458 §5.3: the request names a key id or suite the gateway does not hold. */
const KEY_PROBLEM = JSON.stringify({
  type: "https://iana.org/assignments/http-problem-types#ohttp-key",
  title: "key not recognized",
})

type Event = Omit<GatewayEvent, "requestBytes" | "latencyMs">

/**
 * The Oblivious Gateway Resource (RFC 9458): `POST /gateway` (and `/.well-known/ohttp-gateway`,
 * where relays that follow RFC 9540 post) opens a request, forwards it to the target its origin
 * names, and seals the answer. `GET /ohttp-keys` serves the key list.
 */
export function createGateway({
  keys,
  targets,
  log,
  fetchImpl = (input, init) => fetch(input, init),
}: GatewayOptions): Express {
  const admission = new Admission()
  const app = express()
  app.disable("x-powered-by")
  app.set("etag", false)

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" })
  })

  app.get("/ohttp-keys", (_req, res) => {
    res.set({ "content-type": MEDIA_TYPE_KEYS, "cache-control": "public, max-age=3600" })
    res.end(Buffer.from(keys.keyList))
  })

  async function answer(request: BhttpRequest): Promise<Forwarded & { target?: string }> {
    const { target, allowed } = matchTarget(targets, request)
    if (!target || !allowed) return { ...refusal("notAllowed"), target: target?.name }
    const admitted = admission.admit(target)
    if (typeof admitted !== "function") return { ...admitted, target: target.name }
    try {
      return { ...(await forward(target, request, fetchImpl)), target: target.name }
    } finally {
      admitted()
    }
  }

  /** Seals the answer. A target field the codec refuses turns the answer into a fixed 502. */
  async function seal(opened: GatewayRequest, answered: Forwarded) {
    let sent = answered
    let encoded: Uint8Array
    try {
      encoded = encodeResponse(answered.response)
    } catch (cause) {
      if (!(cause instanceof OhttpError)) throw cause
      sent = refusal("upstreamError")
      encoded = encodeResponse(sent.response)
    }
    return { sealed: await opened.sealResponse(encoded), sent }
  }

  async function handle(body: Uint8Array, res: Response): Promise<Event> {
    let opened: GatewayRequest
    try {
      opened = await decapsulateRequest(keys.keys, body)
    } catch (cause) {
      if (!(cause instanceof OhttpError)) throw cause
      const unknown =
        cause.code === "request.unknownKey" || cause.code === "request.unsupportedSuite"
      res.status(400)
      if (unknown) res.type("application/problem+json").send(KEY_PROBLEM)
      else res.end()
      const outcome = unknown ? "keyRejected" : "undecryptable"
      return { target: "none", outcome, status: 400, code: cause.code, responseBytes: 0 }
    }
    // RFC 9458 §5.2: once the request is open, every error goes back as an encapsulated response.
    let decoded: BhttpRequest | undefined
    let code: OhttpError["code"] | undefined
    try {
      decoded = decodeRequest(opened.request)
    } catch (cause) {
      if (!(cause instanceof OhttpError)) throw cause
      code = cause.code
    }
    const answered: Forwarded & { target?: string } = decoded
      ? await answer(decoded)
      : refusal("malformed")
    const { sealed, sent } = await seal(opened, answered)
    res.set({ "content-type": MEDIA_TYPE_RESPONSE, "cache-control": "no-store" })
    res.end(Buffer.from(sealed))
    return {
      target: answered.target ?? "none",
      outcome: sent.outcome,
      status: sent.response.status,
      code,
      responseBytes: sealed.length,
    }
  }

  const gateway = (req: Request, res: Response, next: NextFunction) => {
    const started = performance.now()
    const done = (event: Event) =>
      log({
        ...event,
        requestBytes: req.body instanceof Buffer ? req.body.length : 0,
        latencyMs: Math.round(performance.now() - started),
      })
    if (!req.is(MEDIA_TYPE_REQUEST) || !(req.body instanceof Buffer)) {
      res.status(415).end()
      done({ target: "none", outcome: "malformed", status: 415, responseBytes: 0 })
      return
    }
    handle(new Uint8Array(req.body), res).then(done, (cause: unknown) => {
      done({ target: "none", outcome: "internal", status: 500, responseBytes: 0 })
      next(cause)
    })
  }
  const raw = express.raw({ type: () => true, limit: maxEncapsulatedRequest(targets) })
  app.post(["/gateway", "/.well-known/ohttp-gateway"], raw, gateway)

  app.use((_req, res) => {
    res.status(404).end()
  })
  // Answers with a bare status: no cause reaches the response or the logs.
  app.use((err: { type?: unknown }, _req: Request, res: Response, _next: NextFunction) => {
    // A body-parser error (it has a type) was never logged; the gateway logged its own.
    const tooLarge = err.type === "entity.too.large"
    const status = tooLarge ? 413 : err.type !== undefined ? 400 : 500
    if (err.type !== undefined) {
      const outcome = tooLarge ? "tooLarge" : "malformed"
      log({ target: "none", outcome, status, requestBytes: 0, responseBytes: 0, latencyMs: 0 })
    }
    if (!res.headersSent) res.status(status).end()
  })
  return app
}
