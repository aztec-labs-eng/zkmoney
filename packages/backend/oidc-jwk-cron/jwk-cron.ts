// JWK sync cron — local dev entry. Boots once, syncs, then repeats hourly under node-cron.
// The deployed path is lambda.ts; both share src/bootSync.ts.

import cron from "node-cron"
import { bootJwkSync, type JwkSyncResult } from "./src/bootSync.js"
import { logger } from "./src/utils/logger.js"
import dotenv from "dotenv"
dotenv.config()
dotenv.config({ path: "../.env" })

async function runOnce(sync: () => Promise<JwkSyncResult>) {
  try {
    logger.log("JWK sync complete:", await sync())
  } catch (err) {
    logger.error("JWK sync failed:", err)
  }
}

async function main() {
  logger.log("=".repeat(60))
  logger.log("OidcKeyRegistry — JWK sync cron")
  logger.log("=".repeat(60))

  const sync = await bootJwkSync()
  if (!sync) process.exit(0)

  logger.log("Running initial JWK sync...")
  await runOnce(sync)

  cron.schedule("0 * * * *", async () => {
    logger.log("Running scheduled JWK sync...")
    await runOnce(sync)
  })
  logger.log("JWK sync cron scheduled (every hour)")

  const shutdown = () => {
    logger.log("Shutting down JWK cron")
    process.exit(0)
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}

main().catch((err) => {
  logger.error("JWK cron failed to start:", err)
  process.exit(1)
})
