/**
 * zkmoney-api — self-hosted analytics ingest (the repo takes no third-party trackers). Three
 * append-only tables: clients fire-and-forget POST /events (allowlisted analytics), the error
 * modal's Report button POSTs full diagnostics to /error-reports, and the paylink lifecycle funnel
 * POSTs to /paylink-events. Reads are plain SQL, except paylink_events, which is read only through
 * its k-anonymous views. With POSTHOG_API_KEY set, the service dual-writes to PostHog server-side:
 * /events rows pass through near-realtime; paylink rows ship only as a delayed, further-coarsened
 * copy (src/posthog/). Postgres stays authoritative either way.
 *
 * Factory + guarded-main shape (mirrors account-service): createApp never calls listen; main()
 * listens only when run directly.
 */

import express, { type Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { pathToFileURL } from "url"
import { SERVICE_PORTS } from "@obsidion/core/constants"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "../src/secrets/index.js"

import { resolveAnalyticsPepper, resolvePepperVersion } from "./src/analyticsPepper.js"
import { requireMetricsKey, resolveMetricsKey } from "./src/metricsKey.js"
import { createPool } from "./src/db/pool.js"
import { createPosthogForwarder } from "./src/posthog/forwarder.js"
import { resolvePosthogPaylinkPepper, startPaylinkForwardJob } from "./src/posthog/paylinkForward.js"
import { createErrorReportsRouter } from "./src/routes/errorReports.js"
import { createEventsRouter } from "./src/routes/events.js"
import { createPaylinkEventsRouter } from "./src/routes/paylinkEvents.js"

dotenv.config({ path: [".env", "../.env"] })

export async function createApp(): Promise<{ app: Express; shutdown: () => Promise<void> }> {
  // Throws before anything is served: pids must never be derived from a weak or absent pepper,
  // and ingest must never run ungated.
  const pepper = resolveAnalyticsPepper()
  const pepperVersion = resolvePepperVersion()
  const ingestGate = requireMetricsKey(resolveMetricsKey())

  const app: Express = express()
  // CloudFront → ALB → here: trust both hops so express-rate-limit keys on the viewer IP.
  // Safe for the same reason as account-service: the ALB only accepts CloudFront-proxied traffic.
  app.set("trust proxy", 2)
  app.use(cors())
  // text/plain is parsed as JSON too: the paylink-web landing beacon POSTs with a text/plain
  // content type — a CORS-simple request that never preflights, so nothing races the page redirect.
  // 8kb matches the edge: the WAF's SizeRestrictions_BODY rule blocks bigger bodies before they
  // arrive, so a larger limit here is unreachable through CloudFront anyway.
  app.use(express.json({ limit: "8kb", type: ["application/json", "text/plain"] }))

  const pool = createPool()

  // PostHog dual-write (both silently off without POSTHOG_API_KEY): /events forwards inline
  // post-insert; the paylink funnel ships only as the delayed degraded copy, and only when the
  // second pepper is configured.
  const posthog = createPosthogForwarder()
  let stopPaylinkForward: (() => Promise<void>) | undefined
  if (posthog) {
    const paylinkPepper = resolvePosthogPaylinkPepper()
    if (paylinkPepper) stopPaylinkForward = startPaylinkForwardJob(pool, posthog, paylinkPepper)
    else console.warn("[posthog] POSTHOG_PAYLINK_PEPPER unset; paylink copy disabled")
  }

  // Ingest lives under /v1/usage — the service's namespace on the shared api.<domain> host.
  app.use("/v1/usage/events", ingestGate, createEventsRouter(pool, posthog ?? undefined))
  app.use("/v1/usage/error-reports", ingestGate, createErrorReportsRouter(pool))
  app.use("/v1/usage/paylink-events", ingestGate, createPaylinkEventsRouter(pool, pepper, pepperVersion))

  // DB-backed so the compose healthcheck and deploy --wait actually detect a dead Postgres.
  app.get("/health", async (_req, res) => {
    try {
      await pool.query("SELECT 1")
      res.json({ status: "ok" })
    } catch {
      res.status(503).json({ status: "db unreachable" })
    }
  })

  return {
    app,
    shutdown: async () => {
      // Order matters: the paylink job's in-flight run must land its captures in the forwarder
      // BEFORE the final flush — the cursor may already sit past those rows.
      await stopPaylinkForward?.()
      await posthog?.stop()
      await pool.end()
    },
  }
}

async function main() {
  // Deployed tiers (OBSIDION_SECRETS_SOURCE=aws) pull DATABASE_URL from SSM into process.env
  // before createApp constructs the pool.
  if (process.env.OBSIDION_TIER) {
    await loadSecretsIntoEnv({
      environment: process.env.OBSIDION_TIER as SecretsEnvironment,
      service: "zkmoney-api",
    })
  }

  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.zkmoneyApi
  const { app, shutdown } = await createApp()

  const server = app.listen(port, () => {
    console.log(`zkmoney-api listening on http://localhost:${port}`)
  })

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, async () => {
      // Drain in-flight requests before closing the pool — every redeploy sends SIGTERM.
      await new Promise((resolve) => server.close(resolve))
      await shutdown()
      process.exit(0)
    })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error("Failed to start zkmoney-api:", error)
    process.exit(1)
  })
}
