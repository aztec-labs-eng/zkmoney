import express from "express"
import type { Express } from "express"
import cors from "cors"
import cron from "node-cron"
import googlePubKeyRouter from "./src/routes/googlePubKey.js"
import emailRegistryRouter from "./src/routes/emailRegistry.js"
import priceRouter from "./src/routes/priceRouter.js"
import mailgunRouter from "./src/routes/mailgun.js"
import { fetchPrices } from "./src/services/priceService.js"
import { SERVICE_PORTS } from "@obsidion/core/constants"
import { AZTEC_NODE_URL, NETWORK } from "./src/utils/constants.js"
import { logger } from "./src/utils/logger.js"
import dotenv from "dotenv"
dotenv.config()
dotenv.config({ path: "../.env" }) // Load parent backend .env too

const app: Express = express()
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.emailRegistry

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

// JWK sync cron used to live here. Per dossier B.4 it has been split into a
// separate process (jwk-cron.ts) so the public-traffic HTTP service no longer
// holds ADMIN_SECRET_KEY. In staging/prod the two are deployed as sibling
// ECS tasks sharing the same image but with different CMDs.

app.listen(PORT, () => {
  logger.log(`Server is running on port ${PORT}`)
  logger.log(`Network: ${NETWORK}`)
  logger.log(`AZTEC_NODE_URL: ${AZTEC_NODE_URL}`)
})

export default app
