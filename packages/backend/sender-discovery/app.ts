import express from "express"
import type { Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { lt } from "drizzle-orm"
import { db, pool } from "./src/db/index.js"
import { transferEvents, transferEventsV2 } from "./src/db/schema.js"
import { createRegisterRouter } from "./src/routes/register.js"
import { createTransfersRouter } from "./src/routes/transfers.js"
import { AppAttestVerifier } from "./src/services/AppAttestVerifier.js"
import { DeviceKeyStore } from "./src/stores/DeviceKeyStore.js"
import { createV2RegisterRouter } from "./src/routes/v2/register.js"
import { createV2TransferRouter } from "./src/routes/v2/transfer.js"
import { createV2PollRouter } from "./src/routes/v2/poll.js"
import { createV2RevokeRouter } from "./src/routes/v2/revoke.js"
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
  /** Override MIN_APP_VERSION for tests. Must be canonical (§4.5). */
  minAppVersion?: string
}

export function createApp(config: AppConfig = {}): {
  app: Express
  deviceKeyStore: DeviceKeyStore
  appAttestVerifier: AppAttestVerifier
} {
  const appAttestEnabled = config.appAttestEnabled ?? process.env.APP_ATTEST_ENABLED !== "false"
  const network = config.network ?? process.env.NETWORK ?? "sandbox"

  if (!isValidNetworkTag(network)) {
    throw new Error(
      `Invalid NETWORK '${network}' — must be 'sandbox', 'testnet', or 'mainnet' (see §C.0)`,
    )
  }
  const networkTag: NetworkTag = network

  const minVersionRaw = config.minAppVersion ?? getMinAppVersion()
  const minAppVersion = parseVersion(minVersionRaw)
  if (!minAppVersion) {
    throw new Error(
      `MIN_APP_VERSION '${minVersionRaw}' does not match canonical major.minor.patch (§4.5)`,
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

  // Services
  const appAttestVerifier = new AppAttestVerifier(!appAttestEnabled)
  const deviceKeyStore = new DeviceKeyStore(pool, network)

  // v1 routes (kept live during rollout per §10)
  const routeOpts = { rateLimit: config.rateLimit }
  app.use("/", createRegisterRouter(appAttestVerifier, deviceKeyStore, routeOpts))
  app.use("/", createTransfersRouter(deviceKeyStore, network, routeOpts))

  // v2 routes
  const v2Opts = { ...routeOpts, appAttestEnabled }
  app.use(
    "/v2",
    createV2RegisterRouter(db, networkTag, minAppVersion, acceptedEnvironment, v2Opts),
  )
  app.use("/v2", createV2TransferRouter(db, networkTag, minAppVersion, v2Opts))
  app.use("/v2", createV2PollRouter(db, networkTag, v2Opts))
  app.use("/v2", createV2RevokeRouter(db, networkTag, minAppVersion, v2Opts))

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "sender-discovery", network })
  })

  return { app, deviceKeyStore, appAttestVerifier }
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
      const v1Result = await db.delete(transferEvents).where(lt(transferEvents.createdAt, cutoff))
      const v2Result = await db
        .delete(transferEventsV2)
        .where(lt(transferEventsV2.createdAt, cutoff))
      const total = (v1Result.rowCount ?? 0) + (v2Result.rowCount ?? 0)
      if (total > 0) {
        console.log(
          `[cleanup] Deleted ${v1Result.rowCount ?? 0} v1 + ${v2Result.rowCount ?? 0} v2 expired transfer events`,
        )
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
