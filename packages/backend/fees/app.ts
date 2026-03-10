import express from "express"
import type { Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import bridgeRouter from "./src/routes/bridge.js"
import { createAppAttestRouter } from "./src/routes/appAttest.js"
import { AppAttestService, ApprovalSigner } from "./src/appAttest/index.js"
import type { AppleAttestConfig } from "./src/appAttest/index.js"
import { readFileSync } from "fs"
import { logger } from "@obsidion/sdk"

dotenv.config()

const app: Express = express()
const PORT = process.env.PORT || 5020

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

// Routes
app.use("/fees/api/bridge", bridgeRouter)

// App Attest routes (only if signing key is configured)
if (process.env.APP_ATTEST_SIGNING_KEY) {
  const signingKeyBytes = Buffer.from(process.env.APP_ATTEST_SIGNING_KEY, "hex")
  const signer = new ApprovalSigner(signingKeyBytes)

  // Load Apple root CA (or test root)
  const rootCaPath = process.env.APP_ATTEST_ROOT_CA_PATH
  const rootCaDer = rootCaPath
    ? new Uint8Array(readFileSync(rootCaPath))
    : new Uint8Array() // Will be set properly in production

  const attestConfig: AppleAttestConfig = {
    rootCaDer,
    expectedRpId: process.env.APP_ATTEST_RP_ID || "TEAMID.com.obsidion.wallet",
    expectedAaguid: new TextEncoder().encode(
      process.env.APP_ATTEST_ENV === "production"
        ? "appattest\0\0\0\0\0\0\0"
        : "appattestdevelop",
    ),
  }

  const appAttestService = new AppAttestService(signer, attestConfig)
  app.use("/fees/api/app-attest", createAppAttestRouter(appAttestService))
  logger.log("App Attest routes enabled")
}

// Health check
app.get("/fees/api/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() })
})

app.listen(PORT, () => {
  logger.log(`Fees service running on port ${PORT}`)
})

export default app
