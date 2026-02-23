/**
 * Bridge Relayer Server
 *
 * This server handles:
 * - User registration (setup deposit EOA with EIP-7702)
 * - Deposit detection (monitor L1 transfers to deposit EOAs)
 * - Sweep execution (sponsor gas to sweep tokens to portal)
 * - L2 claims (claim tokens on behalf of users)
 *
 * API Endpoints:
 *   POST /register   - Register a new user deposit EOA
 *   POST /sweep      - Manually trigger sweep for an EOA
 *   GET  /balance    - Check deposit EOA balance
 *   GET  /health     - Health check
 *
 * Environment Variables:
 *   AZTEC_NODE_URL     - Aztec sandbox URL (default: http://localhost:8080)
 *   L1_RPC_URL         - L1 RPC URL (default: http://localhost:8545)
 *   RELAYER_PRIVATE_KEY - Relayer's L1 private key
 *   PORT               - Server port (default: 3457)
 */

import express from "express"
import type { Express, Request, Response } from "express"
import cors from "cors"
import dotenv from "dotenv"

dotenv.config()

// Configuration
const PORT = parseInt(process.env.PORT ?? "3457", 10)

// Create Express app
const app: Express = express()

// CORS configuration
app.use(
  cors({
    credentials: true,
    origin: true,
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    preflightContinue: false,
    optionsSuccessStatus: 204,
  }),
)

app.use(express.json())

// Health check endpoint
app.get("/health", async (req: Request, res: Response) => {
  res.json({
    status: "ok",
    message: "Bridge relayer service is running",
  })
})

// Placeholder endpoints - to be implemented
app.post("/register", async (req: Request, res: Response) => {
  res.status(501).json({
    error: "Not implemented",
    message: "Use BridgeService.registerUser() directly for now",
  })
})

app.post("/sweep", async (req: Request, res: Response) => {
  res.status(501).json({
    error: "Not implemented",
    message: "Use BridgeService.sweepDeposit() directly for now",
  })
})

app.get("/balance/:eoaAddress", async (req: Request, res: Response) => {
  res.status(501).json({
    error: "Not implemented",
    message: "Use BridgeService.getDepositBalance() directly for now",
  })
})

// Start server
async function main() {
  console.log("=".repeat(60))
  console.log("Bridge Relayer Server")
  console.log("=".repeat(60))

  // Start listening
  app.listen(PORT, () => {
    console.log(`\nServer listening on http://localhost:${PORT}`)
    console.log("\nEndpoints:")
    console.log(`  GET  /health          - Health check`)
    console.log(`  POST /register        - Register user (not implemented)`)
    console.log(`  POST /sweep           - Sweep deposit (not implemented)`)
    console.log(`  GET  /balance/:eoa    - Check balance (not implemented)`)
    console.log("\nPress Ctrl+C to stop\n")
  })
}

// Run
main().catch((error) => {
  console.error("Failed to start server:", error)
  process.exit(1)
})

export default app
