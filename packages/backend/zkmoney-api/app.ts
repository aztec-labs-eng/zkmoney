/**
 * zkmoney-api — self-hosted analytics ingest (the repo takes no third-party trackers). Three
 * append-only tables: clients fire-and-forget POST /events (allowlisted analytics), the error
 * modal's Report button POSTs full diagnostics to /error-reports, and the paylink lifecycle funnel
 * POSTs to /paylink-events. Reads are plain SQL, except paylink_events, which is read only through
 * its k-anonymous views.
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
import { createPool } from "./src/db/pool.js"
import { requireIngestKey, resolveIngestKey } from "./src/ingestKey.js"
import { createErrorReportsRouter } from "./src/routes/errorReports.js"
import { createEventsRouter } from "./src/routes/events.js"
import { createPaylinkEventsRouter } from "./src/routes/paylinkEvents.js"

dotenv.config({ path: [".env", "../.env"] })

export async function createApp(): Promise<{ app: Express; shutdown: () => Promise<void> }> {
  // Throws before anything is served: pids must never be derived from a weak or absent pepper.
  const pepper = resolveAnalyticsPepper()
  const pepperVersion = resolvePepperVersion()
  // Absent key = open ingest, the behaviour of every tier that has not seeded one yet.
  const ingestKey = resolveIngestKey()
  console.log(`zkmoney-api ingest gate: ${ingestKey ? "on" : "off (unauthenticated ingest)"}`)

  const app: Express = express()
  // No `trust proxy`: limiting is global, so nothing here reads the client address.
  app.use(cors())
  app.use(express.json({ limit: "16kb" }))

  const pool = createPool()
  // Per-route rather than app-wide: /health is the ALB's, and it carries no key.
  const gate = requireIngestKey(ingestKey)
  app.use("/events", gate, createEventsRouter(pool))
  app.use("/error-reports", gate, createErrorReportsRouter(pool))
  app.use("/paylink-events", gate, createPaylinkEventsRouter(pool, pepper, pepperVersion))

  // DB-backed so the compose healthcheck and deploy --wait actually detect a dead Postgres.
  app.get("/health", async (_req, res) => {
    try {
      await pool.query("SELECT 1")
      res.json({ status: "ok" })
    } catch {
      res.status(503).json({ status: "db unreachable" })
    }
  })

  return { app, shutdown: () => pool.end() }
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
