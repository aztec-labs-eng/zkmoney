import express from "express"
import type { Express } from "express"
import cors from "cors"
import cron from "node-cron"
import { SERVICE_PORTS } from "@obsidion/core/constants"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "../src/secrets/index.js"
import { AZTEC_NODE_URL, NETWORK } from "./src/utils/constants.js"
import { logger } from "./src/utils/logger.js"
import dotenv from "dotenv"
dotenv.config()
dotenv.config({ path: "../.env" }) // Load parent backend .env too

async function main() {
  // Pull DATABASE_URL, ALLOWED_PAYLINK_DOMAINS, EMAIL_REGISTRY_URL etc. from
  // AWS into process.env before any module that constructs the DB pool or
  // reads config is imported. Db construction is lazy (see src/db/index.ts)
  // so dynamic imports below pick up the resolved env on first query.
  if (process.env.OBSIDION_TIER) {
    await loadSecretsIntoEnv({
      environment: process.env.OBSIDION_TIER as SecretsEnvironment,
      service: "email-registry",
    })
  }

  // Routes import escrowStore / registryStore, both of which import the db
  // module. Dynamic-import them after secrets load so any future eager init
  // inside the import chain reads the right env.
  const googlePubKeyRouter = (await import("./src/routes/googlePubKey.js")).default
  const emailRegistryRouter = (await import("./src/routes/emailRegistry.js")).default
  const priceRouter = (await import("./src/routes/priceRouter.js")).default
  const mailgunRouter = (await import("./src/routes/mailgun.js")).default
  const { fetchPrices } = await import("./src/services/priceService.js")

  const app: Express = express()
  // Trust exactly one proxy hop (CloudFront) so express-rate-limit reads the
  // real client IP from X-Forwarded-For instead of the CF edge address. Value
  // of 1 (not `true`) prevents downstream callers from spoofing the header.
  app.set("trust proxy", 1)
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.oidcKeyRegistry

  app.use(
    cors({
      credentials: true,
      origin: true,
      methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      preflightContinue: false,
      optionsSuccessStatus: 204,
    }),
  )

  // Set additional headers for Private Network requests
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Private-Network", "true")
    next()
  })

  app.use(express.json())

  // Shallow liveness probe — no Postgres / Mailgun / Aztec node checks.
  app.get("/health", (_req, res) => {
    res.json({ ok: true, service: "email-registry", network: NETWORK })
  })

  app.use("/email/api/google", googlePubKeyRouter)
  app.use("/email/api/email-registry", emailRegistryRouter)
  app.use("/email/api/prices", priceRouter)
  app.use("/email/api/mailgun", mailgunRouter)

  // Schedule cron job to update prices every 10 minutes
  cron.schedule("*/10 * * * *", async () => {
    logger.log("Running scheduled price update")
    await fetchPrices()
  })

  // Initial price fetch on startup
  fetchPrices().catch((err) => {
    logger.error("Error during initial price fetch:", err)
  })

  // JWK sync cron is a separate process (jwk-cron.ts) so this HTTP service never holds ADMIN_SECRET_KEY.

  app.listen(PORT, () => {
    logger.log(`Server is running on port ${PORT}`)
    logger.log(`Network: ${NETWORK}`)
    logger.log(`AZTEC_NODE_URL: ${AZTEC_NODE_URL}`)
  })

  return app
}

main().catch((err) => {
  logger.error("email-registry failed to start:", err)
  process.exit(1)
})
