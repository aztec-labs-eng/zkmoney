import express from "express"
import type { Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { lt } from "drizzle-orm"
import { db } from "./src/db/index.js"
import { transferEvents } from "./src/db/schema.js"
import { createRegisterRouter } from "./src/routes/register.js"
import { createTransferRouter } from "./src/routes/transfer.js"
import { createPollRouter } from "./src/routes/poll.js"
import { createRevokeRouter } from "./src/routes/revoke.js"
import {
  getAcceptedEnvironment,
  getMinAppVersion,
  isValidNetworkTag,
  type NetworkTag,
} from "./src/appAttest/constants.js"
import { parseVersion } from "./src/appAttest/versionCheck.js"

dotenv.config()
dotenv.config({ path: "../.env" })

export interface AppConfig {
  appAttestEnabled?: boolean
  rateLimit?: boolean
  network?: string
  /** Override MIN_APP_VERSION for tests. Must be canonical major.minor.patch. */
  minAppVersion?: string
}

export function createApp(config: AppConfig = {}): {
  app: Express
} {
  const appAttestEnabled = config.appAttestEnabled ?? process.env.APP_ATTEST_ENABLED !== "false"
  const network = config.network ?? process.env.NETWORK ?? "sandbox"

  if (!isValidNetworkTag(network)) {
    throw new Error(
      `Invalid NETWORK '${network}' — must be 'sandbox', 'testnet', or 'mainnet'`,
    )
  }
  const networkTag: NetworkTag = network

  const minVersionRaw = config.minAppVersion ?? getMinAppVersion()
  const minAppVersion = parseVersion(minVersionRaw)
  if (!minAppVersion) {
    throw new Error(
      `MIN_APP_VERSION '${minVersionRaw}' does not match canonical major.minor.patch`,
    )
  }
  const acceptedEnvironment = getAcceptedEnvironment()

  const app: Express = express()

  app.use(
    cors({
      credentials: true,
      origin: true,
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Content-Type", "X-App-Version"],
      preflightContinue: false,
      optionsSuccessStatus: 204,
    }),
  )

  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Private-Network", "true")
    next()
  })

  app.use(express.json())

  const routeOpts = { rateLimit: config.rateLimit, appAttestEnabled }
  app.use(
    "/",
    createRegisterRouter(db, networkTag, minAppVersion, acceptedEnvironment, routeOpts),
  )
  app.use("/", createTransferRouter(db, networkTag, minAppVersion, routeOpts))
  app.use("/", createPollRouter(db, networkTag, routeOpts))
  app.use("/", createRevokeRouter(db, networkTag, minAppVersion, routeOpts))

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "sender-discovery", network })
  })

  return { app }
}

// ── Main entry point ─────────────────────────────────────────────────────────

const isMainModule = process.argv[1]?.endsWith("app.ts") || process.argv[1]?.endsWith("app.js")

if (isMainModule) {
  const PORT = process.env.PORT || 5050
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
      `Sender Discovery Service running on port ${PORT} (network: ${NETWORK}, App Attest: ${process.env.APP_ATTEST_ENABLED !== "false" ? "enabled" : "disabled"})`,
    )
  })
}

export default createApp
