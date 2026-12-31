/**
 * zkmoney-api — self-hosted analytics ingest (the repo takes no third-party trackers). Three
 * append-only tables: clients fire-and-forget POST /events (allowlisted analytics), the error
 * modal's Report button POSTs a scrubbed report to /error-reports, and the paylink lifecycle funnel
 * POSTs to /paylink-events. Reads are plain SQL, except paylink_events, which is read only through
 * its k-anonymous views. /feedback (the settings feedback + bug-report sheets) is email-only: it
 * relays to company@obsidion.xyz via Mailgun and stores nothing; unconfigured Mailgun answers 503. With a key for its metrics environment, the service dual-writes to PostHog server-side:
 * /events rows pass through near-realtime, except passkey results not from the wallet, which ship
 * hourly once their hour has closed; paylink rows ship only as a delayed, further-coarsened copy,
 * in acknowledged batches (src/posthog/). Error reports are never exported to PostHog. With
 * SENTRY_DSN set they go to Sentry instead of Postgres, scrubbed and rebuilt here (src/sentry.ts).
 * Postgres stays authoritative for everything else. Two reads sit beside the ingest: GET
 * /v1/app/minimum-version tells the mobile app the oldest build each platform may still run, from
 * SSM (src/routes/minimumVersion.ts), and GET /v1/terms gives the wallets the date on each
 * provider's terms page (src/termsDates.ts). POST /v1/waitlist stores an email for marketing-web's
 * waitlist pages (src/routes/waitlist.ts).
 *
 * Factory + guarded-main shape (mirrors account-service): createApp never calls listen; main()
 * listens only when run directly.
 */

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
import { createTermsRouter } from "./src/routes/terms.js"
import { createWaitlistRouter } from "./src/routes/waitlist.js"
import { requireStorableText } from "./src/storableText.js"
import { createTermsDatesReader } from "./src/termsDates.js"

dotenv.config()

export async function createApp(): Promise<{ app: Express; shutdown: () => Promise<void> }> {
  // Throws before anything is served: pids must never be derived from a weak or absent pepper,
  // and ingest must never run ungated.
  const pepper = resolveAnalyticsPepper()
  const pepperVersion = resolvePepperVersion()
  const ingestGate = requireMetricsKey(resolveMetricsKey())

  const app: Express = express()
  // req.ip is the CloudFront hop in front of the ALB; limiters key on the /svc viewer header first (viewerKey).
  app.set("trust proxy", 1)
  app.use(cors())
  // text/plain is parsed as JSON too: marketing-web's page pings POST with a text/plain content
  // type — a CORS-simple request that never preflights, so nothing races a click leaving the page.
  app.use(express.json({ limit: "16kb", type: ["application/json", "text/plain"] }))
  app.use(requireStorableText)

  const pool = createPool()

  // PostHog dual-write (off without a key for this metrics environment): /events forwards inline
  // post-insert, except passkey results not from the wallet, which the hourly passkey job sends;
  // the paylink funnel ships only as the delayed degraded copy, and only when the second pepper
  // is configured.
  const posthog = createPosthogForwarder()
  let stopPasskeyForward: (() => Promise<void>) | undefined
  let stopPaylinkForward: (() => Promise<void>) | undefined
  if (posthog) {
    stopPasskeyForward = startPasskeyForwardJob(pool, posthog)
    const paylinkPepper = resolvePosthogPaylinkPepper()
    if (paylinkPepper) stopPaylinkForward = startPaylinkForwardJob(pool, posthog, paylinkPepper)
    else console.warn("[posthog] POSTHOG_PAYLINK_PEPPER unset; paylink copy disabled")
  }

  // Optional: without the Mailgun vars the route stays mounted and answers 503, so a
  // misconfigured tier fails visibly in the client instead of dropping submissions.
  const mailer = resolveMailer()
  if (!mailer) console.warn("[feedback] Mailgun not configured; /feedback disabled")

  // Ingest lives under /v1/usage — the service's namespace on the shared api.<domain> host.
  app.use("/v1/usage/events", ingestGate, createEventsRouter(pool, posthog ?? undefined))
  app.use("/v1/usage/error-reports", ingestGate, createErrorReportsRouter(pool))
  app.use("/v1/usage/feedback", ingestGate, createFeedbackRouter(mailer))
  app.use(
    "/v1/usage/paylink-events",
    ingestGate,
    createPaylinkEventsRouter(pool, pepper, pepperVersion),
  )

  // The mobile app's oldest allowed build per platform, which it reads at launch. Public and ungated.
  app.use("/v1/app/minimum-version", createMinimumVersionRouter(resolveMinimumVersions()))

  // The date on each provider's terms page, which the wallets read before a review. Public and
  // ungated; the pages are read on the first request and then at most hourly.
  app.use("/v1/terms", createTermsRouter(createTermsDatesReader()))

  // marketing-web's waitlist pages post from the browser: public and ungated.
  app.use("/v1/waitlist", createWaitlistRouter(pool))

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
      // The jobs settle their in-flight runs before the forwarder's final flush and the pool closes.
      await stopPasskeyForward?.()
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
