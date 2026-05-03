import express from "express"
import type { Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { createAppAttestRouter } from "./src/routes/appAttest.js"
import { createQuoteRouter } from "./src/routes/quote.js"
import { createObsidionFPCRouter } from "./src/routes/obsidionFPC.js"
import { AppAttestFPCService, ApprovalSigner } from "./src/appAttest/index.js"
import {
  QuoteSigner,
  QuoteService,
  StaticPriceProvider,
  CoinGeckoPriceProvider,
} from "./src/quoteService/index.js"
import { ObsidionSigner, ObsidionFPCService } from "./src/ObsidionFPC/index.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  logger,
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  Network,
} from "@obsidion/sdk"
import { SERVICE_PORTS } from "@obsidion/core/constants"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "../src/secrets/index.js"

dotenv.config({ path: [".env", "../.env"] })

const app: Express = express()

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

// Health check
app.get("/fees/api/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() })
})

// ── Async initialization (ContractService + conditional routes) ──────────────
async function initRoutes(network: Network, operatorKey: string | undefined) {
  // Fetch obsidionFPC address from ContractService
  const registryUrl = process.env.ADDRESS_REGISTRY_URL
  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, network)
  const cs = ContractService.getInstance(
    storage,
    undefined,
    undefined,
    network,
    undefined,
    registryUrl,
  )
  await cs.fetchAddressesForRegistry()
  const fpcAddress = await cs.getContractAddress("obsidionFPC")
  ContractService.resetInstance()

  if (fpcAddress) {
    logger.log(`  ObsidionFPC address: ${fpcAddress.toString()}`)
  } else {
    logger.log("  ObsidionFPC address not found in registry — FPC routes disabled")
  }

  // App Attest routes (only if signing key is configured)
  if (process.env.APP_ATTEST_SIGNING_KEY) {
    const signingKeyBytes = Buffer.from(process.env.APP_ATTEST_SIGNING_KEY, "hex")
    const signer = new ApprovalSigner(signingKeyBytes)

    const appAttestService = new AppAttestFPCService(signer)
    app.use("/fees/api/app-attest", createAppAttestRouter(appAttestService))
    logger.log("App Attest routes enabled")
  }

  // Quote service routes (operator key + FPC address required)
  if (operatorKey && fpcAddress) {
    const keyHex = operatorKey.startsWith("0x") ? operatorKey.slice(2) : operatorKey
    const quoteSigner = new QuoteSigner(Buffer.from(keyHex, "hex"))
    const rateNum = BigInt(process.env.QUOTE_RATE_NUM || "1")
    const rateDen = BigInt(process.env.QUOTE_RATE_DEN || "1")
    const feeBips = Number(process.env.QUOTE_FEE_BIPS || "20")
    const validitySeconds = Number(process.env.QUOTE_VALIDITY_SECONDS || "300")

    const staticProvider = new StaticPriceProvider(rateNum, rateDen)
    const useLivePrice = process.env.USE_LIVE_PRICE === "true"
    const priceProvider =
      useLivePrice && process.env.COIN_GECKO_API_KEY
        ? new CoinGeckoPriceProvider(process.env.COIN_GECKO_API_KEY, staticProvider)
        : staticProvider

    const quoteService = new QuoteService(
      quoteSigner,
      fpcAddress,
      priceProvider,
      feeBips,
      validitySeconds,
    )
    app.use("/fees/api/quote", createQuoteRouter(quoteService))
    logger.log("Quote service routes enabled")
  }

  // ObsidionFPC routes (unified sponsor + quote)
  if (operatorKey && fpcAddress) {
    const keyHex = operatorKey.startsWith("0x") ? operatorKey.slice(2) : operatorKey
    const fpcSigner = new ObsidionSigner(Buffer.from(keyHex, "hex"))
    const fpcFeeBips = Number(process.env.FPC_FEE_BIPS || "20")
    const fpcValiditySeconds = Number(process.env.FPC_VALIDITY_SECONDS || "300")
    const fpcGasBufferPercent = Number(process.env.FPC_GAS_BUFFER_PERCENT || "10")

    const fpcRateNum = BigInt(process.env.FPC_RATE_NUM || "1")
    const fpcRateDen = BigInt(process.env.FPC_RATE_DEN || "1")
    const fpcStaticProvider = new StaticPriceProvider(fpcRateNum, fpcRateDen)
    const fpcUseLivePrice = process.env.FPC_USE_LIVE_PRICE === "true"
    const fpcPriceProvider =
      fpcUseLivePrice && process.env.COIN_GECKO_API_KEY
        ? new CoinGeckoPriceProvider(process.env.COIN_GECKO_API_KEY, fpcStaticProvider)
        : fpcStaticProvider

    const fpcService = new ObsidionFPCService(
      fpcSigner,
      fpcAddress,
      fpcPriceProvider,
      fpcFeeBips,
      fpcValiditySeconds,
      fpcGasBufferPercent,
      fpcAddress,
    )
    app.use("/fees/api/fpc", createObsidionFPCRouter(fpcService))
    logger.log("ObsidionFPC routes enabled")
  }
}

// ── Startup ───────────────────────────────────────────────────────────────────
//
// Reads happen here, not at module load, so loadSecretsIntoEnv() can populate
// process.env from zk_money/<tier>/fees/runtime first when ZK_MONEY_TIER is
// set. Local dev (no tier) falls through to dotenv reads.
async function main() {
  if (process.env.ZK_MONEY_TIER) {
    await loadSecretsIntoEnv({
      environment: process.env.ZK_MONEY_TIER as SecretsEnvironment,
      service: "fees",
    })
  }

  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.fees
  const network = (process.env.NETWORK ?? Network.SANDBOX) as Network
  const operatorKey = process.env.OBSIDION_FPC_OPERATOR_KEY as string | undefined

  app.listen(port, async () => {
    logger.log(`Fees service running on port ${port} (${network})`)
    await initRoutes(network, operatorKey).catch((err) => {
      logger.error("Failed to initialize fee routes:", err)
    })
  })
}

main().catch((err) => {
  logger.error("Failed to start fees service:", err)
  process.exit(1)
})

export default app
