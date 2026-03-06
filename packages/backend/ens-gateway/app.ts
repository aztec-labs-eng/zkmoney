/**
 * ENS CCIP-Read Gateway Server
 *
 * Resolves ENS wildcard queries (e.g. alice.zk.money) to fresh stealth
 * deposit addresses via EIP-3668 CCIP-Read.
 *
 * Endpoints:
 *   GET  /health                - Health check
 *   GET  /:sender/:data         - CCIP-Read resolution (returns signed stealth address)
 *   POST /register              - Register username → stealth key + L2 address
 *
 * Background:
 *   SweepPoller checks all generated addresses for ERC20 balances and triggers
 *   the bridge-relayer's /sweep-stealth when funded.
 */

import express from "express"
import type { Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { pathToFileURL } from "url"

import { loadConfig, type GatewayConfig } from "./src/utils/config.js"
import { StealthAddressService } from "./src/services/StealthAddressService.js"
import { SigningService } from "./src/services/SigningService.js"
import { SweepPoller } from "./src/services/SweepPoller.js"
import { createResolveRouter } from "./src/routes/resolve.js"
import { createRegisterRouter } from "./src/routes/register.js"

dotenv.config()

export function createApp(config: GatewayConfig): {
  app: Express
  stealthService: StealthAddressService
  signingService: SigningService
  sweepPoller: SweepPoller
} {
  const app: Express = express()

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

  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Private-Network", "true")
    next()
  })

  app.use(express.json())

  // Initialize services
  const stealthService = new StealthAddressService(config)
  const signingService = new SigningService(config)
  const sweepPoller = new SweepPoller(config)

  // Health check
  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      message: "ENS gateway service is running",
      signer: signingService.signerAddress,
    })
  })

  // CCIP-Read resolution endpoint
  app.use("/", createResolveRouter(stealthService, signingService, config))

  // User registration
  app.use("/register", createRegisterRouter())

  // Start sweep poller
  sweepPoller.start()

  return { app, stealthService, signingService, sweepPoller }
}

async function main() {
  console.log("=".repeat(60))
  console.log("ENS CCIP-Read Gateway")
  console.log("=".repeat(60))

  const config = loadConfig()
  const { app, signingService, sweepPoller } = createApp(config)

  app.listen(config.port, () => {
    console.log(`\nServer listening on http://localhost:${config.port}`)
    console.log(`  Signer: ${signingService.signerAddress}`)
    console.log(`  Resolver: ${config.resolverAddress}`)
    console.log(`  Factory: ${config.factoryAddress}`)
    console.log(`  Portal: ${config.portalAddress}`)
    console.log(`  Token: ${config.tokenAddress}`)
    console.log(`  Relayer: ${config.relayerUrl}`)
    console.log(`  Response TTL: ${config.responseTtl}s`)
    console.log(`  Sweep poll interval: ${config.sweepPollInterval}ms`)
    console.log("\nEndpoints:")
    console.log(`  GET  /health              - Health check`)
    console.log(`  GET  /:sender/:data       - CCIP-Read resolution`)
    console.log(`  POST /register            - User registration`)
    console.log("\nPress Ctrl+C to stop\n")
  })

  // Graceful shutdown
  process.on("SIGINT", () => {
    sweepPoller.stop()
    process.exit(0)
  })
  process.on("SIGTERM", () => {
    sweepPoller.stop()
    process.exit(0)
  })
}

// Only run when executed directly (not imported in tests)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error("Failed to start server:", error)
    process.exit(1)
  })
}

export default createApp
