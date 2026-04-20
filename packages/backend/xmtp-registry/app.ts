import express from "express"
import type { Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { pool } from "./src/db/index.js"
import { createRegisterRouter } from "./src/routes/register.js"
import { createResolveRouter } from "./src/routes/resolve.js"
import { AppAttestVerifier } from "./src/services/AppAttestVerifier.js"
import { XmtpRegistryStore } from "./src/stores/XmtpRegistryStore.js"

dotenv.config()
dotenv.config({ path: "../.env" })

export interface AppConfig {
  appAttestEnabled?: boolean
  rateLimit?: boolean
  network?: string
}

export function createApp(config: AppConfig = {}): {
  app: Express
  registryStore: XmtpRegistryStore
  appAttestVerifier: AppAttestVerifier
} {
  const appAttestEnabled =
    config.appAttestEnabled ?? process.env.APP_ATTEST_ENABLED !== "false"
  const network = config.network ?? process.env.NETWORK ?? "sandbox"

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

  const appAttestVerifier = new AppAttestVerifier(!appAttestEnabled)
  const registryStore = new XmtpRegistryStore(pool, network)

  const routeOpts = { rateLimit: config.rateLimit }
  app.use("/", createRegisterRouter(appAttestVerifier, registryStore, routeOpts))
  app.use("/", createResolveRouter(registryStore, routeOpts))

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "xmtp-registry", network })
  })

  return { app, registryStore, appAttestVerifier }
}

// ── Main entry point ─────────────────────────────────────────────────────────

const isMainModule =
  process.argv[1]?.endsWith("app.ts") || process.argv[1]?.endsWith("app.js")

if (isMainModule) {
  const PORT = process.env.PORT || 5060
  const NETWORK = process.env.NETWORK ?? "sandbox"

  const { app } = createApp()

  app.listen(PORT, () => {
    console.log(
      `XMTP Registry running on port ${PORT} (network: ${NETWORK}, App Attest: ${
        process.env.APP_ATTEST_ENABLED !== "false" ? "enabled" : "disabled"
      })`,
    )
  })
}

export default createApp
