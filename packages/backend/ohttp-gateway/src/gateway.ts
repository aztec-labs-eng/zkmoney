import { type Server, createServer } from "node:http"
import express, { type Express, type NextFunction, type Request, type Response } from "express"
import {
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
import { InFlight, type Limits, maxEncapsulatedRequest, requestBudget } from "./budget.js"
import type { Target } from "./config.js"
import {
  Admission,
  type Forwarded,
  checkContent,
  forward,
  matchTarget,
  refusal,
} from "./forward.js"
import type { GatewayKeys } from "./keys.js"
import type { GatewayEvent, GatewayLog } from "./log.js"

export interface GatewayOptions {
  readonly keys: GatewayKeys
  readonly targets: readonly Target[]
  readonly limits: Limits
  readonly log: GatewayLog
  /** The fetch that reaches the targets. */
  readonly fetchImpl?: typeof fetch
  /** The clock of the per-target rate windows. */
  readonly now?: () => number
}

/** RFC 9458 §5.3: the request names a key id or suite the gateway does not hold. */
const KEY_PROBLEM = JSON.stringify({
  type: "https://iana.org/assignments/http-problem-types#ohttp-key",
  title: "key not recognized",
})

type Event = Omit<GatewayEvent, "requestBytes" | "latencyMs">

/** The body, read up to its declared length; a client that sends more is cut off. */
function readBody(req: Request, length: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const body = new Uint8Array(length)
    let offset = 0
    req.on("data", (chunk: Buffer) => {
      if (offset + chunk.length > length) {
        req.destroy()
        reject(new Error("body over its content-length"))
        return
      }
      body.set(chunk, offset)
      offset += chunk.length
    })
    req.on("end", () => {
      if (offset === length) resolve(body)
      else reject(new Error("body under its content-length"))
    })
    req.on("error", reject)
    req.on("aborted", () => reject(new Error("aborted")))
  })
}

/**
 * The Oblivious Gateway Resource (RFC 9458): `POST /gateway` (and `/.well-known/ohttp-gateway`,
 * where relays that follow RFC 9540 post) opens a request, forwards it to the target its origin
 * names, and seals the answer. `GET /ohttp-keys` serves the key list.
 */
export function createGateway({
  keys,
  targets,
  limits,
  log,
  fetchImpl = (input, init) => fetch(input, init),
  now = Date.now,
}: GatewayOptions): Express {
  const admission = new Admission(now)
  const inFlight = new InFlight(limits.maxInFlight, requestBudget(targets, limits))
  const maxBody = maxEncapsulatedRequest(targets)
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

  /** The target's slot is held until the sealed answer is written, so it bounds live responses. */
  async function answer(
    request: BhttpRequest,
    res: Response,
  ): Promise<Forwarded & { target?: string }> {
    const { target, allowed } = matchTarget(targets, request)
    if (!target || !allowed) return { ...refusal("notAllowed"), target: target?.name }
    const refused = checkContent(target, request)
    if (refused) return { ...refused, target: target.name }
    const admitted = admission.admit(target)
    if (typeof admitted !== "function") return { ...admitted, target: target.name }
    res.on("close", admitted)
    return { ...(await forward(target, request, fetchImpl)), target: target.name }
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
      return { target: "none", outcome, status: 400, responseBytes: 0 }
    }
    // RFC 9458 §5.2: once the request is open, every error goes back as an encapsulated response.
    let decoded: BhttpRequest | undefined
    try {
      decoded = decodeRequest(opened.request)
    } catch (cause) {
      if (!(cause instanceof OhttpError)) throw cause
    }
    const answered: Forwarded & { target?: string } = decoded
      ? await answer(decoded, res)
      : refusal("malformed")
    const { sealed, sent } = await seal(opened, answered)
    res.set({ "content-type": MEDIA_TYPE_RESPONSE, "cache-control": "no-store" })
    res.end(sealed)
    return {
      target: answered.target ?? "none",
      outcome: sent.outcome,
      status: sent.response.status,
      responseBytes: sealed.length,
    }
  }

  /**
   * Checks the declared length and the in-flight budget before reading a byte, so a body the
   * gateway cannot hold is never buffered. These answers come before opening, so they are plain.
   */
  const gateway = (req: Request, res: Response, next: NextFunction) => {
    const started = performance.now()
    let requestBytes = 0
    const done = (event: Event) =>
      log({ ...event, requestBytes, latencyMs: Math.round(performance.now() - started) })
    const refuse = (status: number, outcome: Event["outcome"], retryAfter?: number) => {
      res.set("connection", "close")
      if (retryAfter !== undefined) res.set("retry-after", String(retryAfter))
      res.status(status).end()
      done({ target: "none", outcome, status, responseBytes: 0 })
    }
    if (!req.is(MEDIA_TYPE_REQUEST)) return refuse(415, "unsupportedMedia")
    const declared = req.headers["content-length"]
    if (declared === undefined || req.headers["transfer-encoding"] !== undefined) {
      return refuse(411, "lengthRequired")
    }
    const length = Number(declared)
    if (length > maxBody) return refuse(413, "tooLarge")
    const release = inFlight.take(length)
    if (!release) return refuse(503, "overloaded", 1)
    res.on("close", release)
    requestBytes = length
    readBody(req, length)
      .then(
        (body) => handle(body, res),
        (): Event => {
          res.set("connection", "close").status(400).end()
          return { target: "none", outcome: "malformed", status: 400, responseBytes: 0 }
        },
      )
      .then(done, (cause: unknown) => {
        done({ target: "none", outcome: "internal", status: 500, responseBytes: 0 })
        next(cause)
      })
  }
  app.post(["/gateway", "/.well-known/ohttp-gateway"], gateway)

  app.use((_req, res) => {
    res.status(404).end()
  })
  // Answers with a bare status: no cause reaches the response or the logs.
  app.use((_err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (!res.headersSent) res.status(500).end()
    else res.destroy()
  })
  return app
}

/**
 * The gateway's HTTP server, with bounds on connections and on how long a client may take to
 * send. The keep-alive outlasts the ALB's idle timeout (at most 180 s), so the ALB closes first.
 */
export function createGatewayServer(app: Express, limits: Limits): Server {
  const server = createServer(
    { headersTimeout: 10_000, requestTimeout: 30_000, keepAliveTimeout: 185_000 },
    app,
  )
  server.maxConnections = limits.maxConnections
  return server
}
