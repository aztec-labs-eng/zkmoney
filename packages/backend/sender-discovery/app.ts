import express from "express"
import type { Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { lt } from "drizzle-orm"
import { db, pool } from "./src/db/index.js"
import { transferEvents } from "./src/db/schema.js"
import { createRegisterRouter } from "./src/routes/register.js"
import { createTransfersRouter } from "./src/routes/transfers.js"
import { AppAttestVerifier } from "./src/services/AppAttestVerifier.js"
import { Network, SERVICE_PORTS } from "@obsidion/core/constants"
import { DeviceKeyStore } from "./src/stores/DeviceKeyStore.js"

dotenv.config()
dotenv.config({ path: "../.env" })

export interface AppConfig {
  appAttestEnabled?: boolean
  rateLimit?: boolean
  network?: string
}

export function createApp(config: AppConfig = {}): {
  app: Express
  deviceKeyStore: DeviceKeyStore
  appAttestVerifier: AppAttestVerifier
} {
  const appAttestEnabled = config.appAttestEnabled ?? process.env.APP_ATTEST_ENABLED !== "false"
  const network = config.network ?? process.env.NETWORK ?? Network.SANDBOX

  const app: Express = express()

  app.use(
    cors({
      credentials: true,
      origin: true,
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Content-Type"],
      preflightContinue: false,
      optionsSuccessStatus: 204,
    }),
  )

  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Private-Network", "true")
    next()
  })

  app.use(express.json())

  // Services
  const appAttestVerifier = new AppAttestVerifier(!appAttestEnabled)
  const deviceKeyStore = new DeviceKeyStore(pool, network)

  // Routes
  const routeOpts = { rateLimit: config.rateLimit }
  app.use("/", createRegisterRouter(appAttestVerifier, deviceKeyStore, routeOpts))
  app.use("/", createTransfersRouter(deviceKeyStore, network, routeOpts))

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "sender-discovery", network })
  })

  return { app, deviceKeyStore, appAttestVerifier }
}

// ── Main entry point ─────────────────────────────────────────────────────────

const isMainModule = process.argv[1]?.endsWith("app.ts") || process.argv[1]?.endsWith("app.js")

if (isMainModule) {
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.senderDiscovery
  const NETWORK = process.env.NETWORK ?? "sandbox"

  const { app } = createApp()

  // TTL cleanup: delete transfer events older than 30 days (runs every hour)
  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000
  const ONE_HOUR_MS = 60 * 60 * 1000

  setInterval(async () => {
    try {
      const cutoff = new Date(Date.now() - THIRTY_DAYS_MS)
      const result = await db.delete(transferEvents).where(lt(transferEvents.createdAt, cutoff))
      if (result.rowCount && result.rowCount > 0) {
        console.log(`[cleanup] Deleted ${result.rowCount} expired transfer events`)
      }
    } catch (err) {
      console.error("[cleanup] Failed to clean up expired events:", err)
    }
  }, ONE_HOUR_MS)

  app.listen(PORT, () => {
    console.log(
      `Sender Discovery Service running on port ${PORT} (network: ${NETWORK}, App Attest: ${
        process.env.APP_ATTEST_ENABLED !== "false" ? "enabled" : "disabled"
      })`,
    )
  })
}

export default createApp
