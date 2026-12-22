import express, { type Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { pathToFileURL } from "url"
import { SERVICE_PORTS } from "@obsidion/core/constants"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "@obsidion/service-runtime/secrets"

import { resolveAnalyticsPepper, resolvePepperVersion } from "./src/analyticsPepper.js"
import { requireMetricsKey, resolveMetricsKey } from "./src/metricsKey.js"
import { createPool } from "./src/db/pool.js"
import { createPosthogForwarder } from "./src/posthog/forwarder.js"
import { startPasskeyForwardJob } from "./src/posthog/passkeyForward.js"
import {
  resolvePosthogPaylinkPepper,
  startPaylinkForwardJob,
} from "./src/posthog/paylinkForward.js"
import { resolveMailer } from "./src/mailgun.js"
import { createErrorReportsRouter } from "./src/routes/errorReports.js"
import { createEventsRouter } from "./src/routes/events.js"
import { createFeedbackRouter } from "./src/routes/feedback.js"
import { createMinimumVersionRouter, resolveMinimumVersions } from "./src/routes/minimumVersion.js"
import { createPaylinkEventsRouter } from "./src/routes/paylinkEvents.js"
import { createWaitlistRouter } from "./src/routes/waitlist.js"
import { requireStorableText } from "./src/storableText.js"

dotenv.config()

export async function createApp(): Promise<{ app: Express; shutdown: () => Promise<void> }> {
  const pepper = resolveAnalyticsPepper()
  const pepperVersion = resolvePepperVersion()
  const ingestGate = requireMetricsKey(resolveMetricsKey())

  const app: Express = express()
  app.set("trust proxy", 1)
  app.use(cors())
  app.use(express.json({ limit: "16kb", type: ["application/json", "text/plain"] }))
  app.use(requireStorableText)

  const pool = createPool()

  const posthog = createPosthogForwarder()
  let stopPasskeyForward: (() => Promise<void>) | undefined
  let stopPaylinkForward: (() => Promise<void>) | undefined
  if (posthog) {
    stopPasskeyForward = startPasskeyForwardJob(pool, posthog)
    const paylinkPepper = resolvePosthogPaylinkPepper()
    if (paylinkPepper) stopPaylinkForward = startPaylinkForwardJob(pool, posthog, paylinkPepper)
    else console.warn("[posthog] POSTHOG_PAYLINK_PEPPER unset; paylink copy disabled")
  }

  const mailer = resolveMailer()
  if (!mailer) console.warn("[feedback] Mailgun not configured; /feedback disabled")

  app.use("/v1/usage/events", ingestGate, createEventsRouter(pool, posthog ?? undefined))
  app.use("/v1/usage/error-reports", ingestGate, createErrorReportsRouter(pool))
  app.use("/v1/usage/feedback", ingestGate, createFeedbackRouter(mailer))
  app.use(
    "/v1/usage/paylink-events",
    ingestGate,
    createPaylinkEventsRouter(pool, pepper, pepperVersion),
  )

  app.use("/v1/app/minimum-version", createMinimumVersionRouter(resolveMinimumVersions()))

  app.use("/v1/waitlist", createWaitlistRouter(pool))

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
      await stopPasskeyForward?.()
      await stopPaylinkForward?.()
      await posthog?.stop()
      await pool.end()
    },
  }
}

async function main() {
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
