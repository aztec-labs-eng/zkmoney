import express from "express"
import type { Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { logger, Network } from "@obsidion/sdk"
import { SERVICE_PORTS } from "@obsidion/core/constants"
import { createAndroidAttestationRouter } from "./src/routes/verifyAndroidAttestation.js"

dotenv.config({ path: [".env", "../.env"] })

const app: Express = express()
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.fees
const NETWORK = (process.env.NETWORK ?? Network.SANDBOX) as Network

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

// Health check. ECS target group + container healthCheck (iac/modules/
// ecs-service) probe `/health` by default; the `/fees/api/health` form
// stays for compose-era callers that may still hit it.
app.get(["/health", "/fees/api/health"], (req, res) => {
  res.json({ status: "ok", service: "fees", timestamp: new Date().toISOString() })
})

// Android Play Integrity + Key Attestation gate for fee-sponsorship enrollment
app.use("/attestation/android", createAndroidAttestationRouter())

app.listen(PORT, () => {
  logger.log(`Fees service running on port ${PORT} (${NETWORK})`)
})

export default app
