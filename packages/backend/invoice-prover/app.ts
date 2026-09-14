/**
 * invoice-prover — a repaired DKIM-signed invoice in, a zero-knowledge proof of its payable total
 * out. The scanner finds and describes; the wallet pays; this service proves.
 *
 * Four rules govern everything below, and none of them is a preference.
 *
 * 1. THE SERVICE IS TRUSTED FOR AVAILABILITY, NEVER FOR CORRECTNESS. It cannot forge a proof
 *    without the sender's DKIM private key, so the entire range of malicious behaviour available to
 *    it is: refuse, or prove something true. That is why a missing circuit answers 503 and never a
 *    result — nobody may later "optimise" this into asserting an answer instead of proving one. A
 *    figure this service computed and returned would be indistinguishable to the caller from a
 *    proven one and worth nothing to a verifier.
 * 2. THE SIGNATURE IS RE-VERIFIED HERE. The caller is the party that benefits from a proof, so its
 *    word that a message verified is worth nothing. The reference verifier runs again, in this
 *    process, on the bytes that arrived, and its verdict is the gate.
 * 3. NOTHING ABOUT A MESSAGE IS LOGGED, at any level: no body, no subject, no address, no header,
 *    no amount, no fragment of any of them. `src/logging.ts` is the whole logging surface and
 *    `test/noContentLogging.test.ts` fails a log line that reaches for the payload.
 * 4. EVERY REQUEST IS BOUNDED — a byte cap on the envelope, a rate limit per viewer IP, and a cap
 *    on proofs in flight, which is the one that actually protects a CPU-bound host.
 *
 * Factory + guarded main (account-service shape): createApp(config) returns the app plus shutdown
 * and never listens; main() listens only when run directly, which is what keeps it testable.
 */

import express, { type Express, type NextFunction, type Request, type Response } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { pathToFileURL } from "url"

import { loadConfig, type InvoiceProverConfig } from "./src/config.js"
import { log } from "./src/logging.js"
import { bearerGate } from "./src/gating/auth.js"
import { ConcurrencyGate, createProveLimiter } from "./src/gating/rateLimiting.js"
import { InvoiceJobs } from "./src/invoice/jobs.js"
import { recordsLookup } from "./src/invoice/keys.js"
import { nodePipeline, type NodePipeline } from "./src/invoice/pipeline.js"
import { poolSize } from "./src/invoice/pool.js"
import { selectProver, type Prover } from "./src/prover/index.js"
import { createInvoiceRouter } from "./src/routes/invoiceRouter.js"
import { createProveRouter } from "./src/routes/proveRouter.js"
import type { KeyResolver } from "./src/witness/build.js"
import type { KeyLookup } from "./src/witness/oracle.js"

dotenv.config({ path: [".env", "../.env"] })

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"])

/** FREEZE=true: mutating handlers 503 with no restart. Reads stay live so an operator can look. */
function freezeGate(frozen: boolean) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (frozen && MUTATING_METHODS.has(req.method)) {
      res.status(503).json({ error: "service frozen", reason: "frozen" })
      return
    }
    next()
  }
}

/** express.json's own refusal, given the same JSON shape as every other refusal here. */
function bodyLimitGate(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (err && typeof err === "object" && (err as { type?: string }).type === "entity.too.large") {
    res.status(413).json({ error: "request is too large", reason: "message_too_large" })
    return
  }
  if (err && typeof err === "object" && (err as { type?: string }).type === "entity.parse.failed") {
    res.status(400).json({ error: "body is not JSON", reason: "invalid_request" })
    return
  }
  next(err)
}

export interface AppOverrides {
  /** Injected by the suites so a corpus key is published without a DNS round trip. */
  resolveKey?: KeyResolver
  /** The same, for the invoice tree's re-verification. */
  lookupKey?: KeyLookup
  /** Injected by the suites to stand in for a circuit that has not landed. */
  prover?: Prover
  /** Injected by the suites to stand in for the tree. */
  invoicePipeline?: NodePipeline
}

export function createApp(
  config: InvoiceProverConfig,
  overrides: AppOverrides = {},
): {
  app: Express
  prover: Prover
  invoices: InvoiceJobs
  /** Invoice circuits not on disk. */
  missingCircuits: () => string[]
  /** Loads every circuit into every worker ahead of the first job. */
  warm: () => Promise<void>
  shutdown: () => Promise<void>
} {
  const app: Express = express()
  // CloudFront → ALB → here, as in account-service: trust both hops so the limiter keys on the
  // viewer's IP rather than the load balancer's.
  app.set("trust proxy", 2)
  app.use(
    cors({
      credentials: true,
      origin: true,
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      exposedHeaders: ["Retry-After"],
      optionsSuccessStatus: 204,
    }),
  )
  app.use(express.json({ limit: config.maxRequestBytes }))
  // A page claim carries field elements as bigints; on the wire they are hex fields.
  app.set("json replacer", (_key: string, value: unknown) =>
    typeof value === "bigint" ? `0x${value.toString(16).padStart(64, "0")}` : value,
  )
  app.use(bodyLimitGate)
  app.use(freezeGate(config.freeze))

  const prover = overrides.prover ?? selectProver(config)
  const gate = new ConcurrencyGate(config.maxConcurrentProofs)
  const pipeline =
    overrides.invoicePipeline ??
    nodePipeline({
      ...(config.workers !== undefined ? { workers: config.workers } : {}),
      ...(config.threads !== undefined ? { threads: config.threads } : {}),
    })
  const invoices = new InvoiceJobs(pipeline.prove, {
    maxQueued: config.maxQueuedInvoices,
    timeoutMs: config.invoiceTimeoutMs,
    resultTtlMs: config.invoiceResultTtlMs,
  })
  const lookupKey =
    overrides.lookupKey ??
    (config.keyRecordsPath ? recordsLookup(config.keyRecordsPath) : undefined)

  // Mounted first: `/prove` is a prefix of this path. Polling is unlimited; the POST has the limiter.
  app.use(
    "/prove/invoice",
    bearerGate(config.authToken, config.IS_TEST_MODE),
    createInvoiceRouter({
      config,
      jobs: invoices,
      missingCircuits: pipeline.missing,
      ...(lookupKey ? { lookupKey } : {}),
    }),
  )
  app.use(
    "/prove",
    bearerGate(config.authToken, config.IS_TEST_MODE),
    createProveLimiter(config.rateLimit, config.IS_TEST_MODE),
    createProveRouter({ config, prover, gate, resolveKey: overrides.resolveKey }),
  )

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      testMode: config.IS_TEST_MODE,
      frozen: config.freeze,
      // Whether a circuit is loaded, not where it is: a path is infrastructure detail.
      circuit: prover.circuit ? "configured" : "unavailable",
      inFlight: gate.busy,
      invoiceTree: pipeline.missing().length === 0 ? "configured" : "unavailable",
      invoicesQueued: invoices.depth,
      workers: pipeline.size.workers,
    })
  })

  return {
    app,
    prover,
    invoices,
    missingCircuits: pipeline.missing,
    warm: pipeline.warm,
    shutdown: () => pipeline.dispose(),
  }
}

async function main() {
  console.log("=".repeat(60))
  console.log("Obsidion invoice-prover")
  console.log("=".repeat(60))

  const config = loadConfig()
  const { app, prover, missingCircuits, warm } = createApp(config)
  const size = poolSize(config)

  app.listen(config.port, () => {
    console.log(`\nServer listening on http://localhost:${config.port}`)
    console.log(`  Circuit: ${prover.circuit ?? "none configured — /prove answers 503"}`)
    console.log(
      `  Invoice tree: ${
        missingCircuits().length === 0 ? "on disk" : "missing — /prove/invoice answers 503"
      }`,
    )
    console.log(`  Max concurrent proofs: ${config.maxConcurrentProofs}`)
    console.log(`  Invoice workers: ${size.workers} x ${size.threads} threads`)
    console.log(`  Max request bytes: ${config.maxRequestBytes}`)
    console.log(`  Test mode: ${config.IS_TEST_MODE}`)
    console.log("\nEndpoints:")
    console.log("  GET  /health")
    console.log("  POST /prove")
    console.log("  POST /prove/invoice")
    console.log("  GET  /prove/invoice/:id")
    console.log("  DELETE /prove/invoice/:id")
    console.log("\nPress Ctrl+C to stop\n")
  })

  if (missingCircuits().length === 0) {
    const started = Date.now()
    warm()
      .then(() => log("invoice workers warm", { ms: Date.now() - started, workers: size.workers }))
      .catch((error: unknown) =>
        log("invoice workers failed to warm", {
          kind: error instanceof Error ? error.name : typeof error,
        }),
      )
  }

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      log("shutdown", { signal })
      process.exit(0)
    })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error("Failed to start invoice-prover:", error instanceof Error ? error.message : error)
    process.exit(1)
  })
}

export default createApp
