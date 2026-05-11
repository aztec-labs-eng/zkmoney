import express from "express"
import type { Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { pool } from "./src/db/index.js"
import { createRegisterRouter } from "./src/routes/register.js"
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
  // NOTE: the transfer-announcement path (`POST /transfer`, `GET /transfers/:recipientHash`)
  // was removed in Unit 9 of the XMTP migration. XMTP DMs are now the sole
  // transport for tag-to-tag fund notifications. `/register` + `device_keys`
  // remain in case any other path binds an Ed25519 device key.
  const routeOpts = { rateLimit: config.rateLimit }
  app.use("/", createRegisterRouter(appAttestVerifier, deviceKeyStore, routeOpts))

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

  app.listen(PORT, () => {
    console.log(
      `Sender Discovery Service running on port ${PORT} (network: ${NETWORK}, App Attest: ${
        process.env.APP_ATTEST_ENABLED !== "false" ? "enabled" : "disabled"
      })`,
    )
  })
}

export default createApp
