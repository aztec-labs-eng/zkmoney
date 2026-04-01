import express from "express"
import type { Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import bridgeRouter from "./src/routes/bridge.js"
import { createAppAttestRouter } from "./src/routes/appAttest.js"
import { createQuoteRouter } from "./src/routes/quote.js"
import { createMergeFPCRouter } from "./src/routes/mergeFPC.js"
import {
  AppAttestFPCService,
  ApprovalSigner,
  EnrollmentPortalClient,
} from "./src/appAttest/index.js"
import {
  QuoteSigner,
  QuoteService,
  StaticPriceProvider,
  CoinGeckoPriceProvider,
} from "./src/quoteService/index.js"
import { MergeSigner, MergeFPCService } from "./src/ObsidionFPC/index.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { logger } from "@obsidion/sdk"
import { createPublicClient, http } from "viem"
import { foundry } from "viem/chains"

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

  const appAttestService = new AppAttestFPCService(signer, {} as EnrollmentPortalClient)
  app.use("/fees/api/app-attest", createAppAttestRouter(appAttestService))
  logger.log("App Attest routes enabled")
}

// Quote service routes (only if signing key and FPC address are configured)
if (process.env.QUOTE_SERVICE_PRIVATE_KEY && process.env.FPC_MULTI_ASSET_ADDRESS) {
  const quoteKeyBytes = Buffer.from(process.env.QUOTE_SERVICE_PRIVATE_KEY, "hex")
  const quoteSigner = new QuoteSigner(quoteKeyBytes)
  const fpcAddress = AztecAddress.fromString(process.env.FPC_MULTI_ASSET_ADDRESS)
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

// MergeFPC routes (unified sponsor + quote)
if (process.env.MERGE_FPC_PRIVATE_KEY && process.env.MERGE_FPC_ADDRESS) {
  const mergeKeyBytes = Buffer.from(process.env.MERGE_FPC_PRIVATE_KEY, "hex")
  const mergeSigner = new MergeSigner(mergeKeyBytes)
  const mergeFpcAddress = AztecAddress.fromString(process.env.MERGE_FPC_ADDRESS)
  const mergeFeeBips = Number(process.env.MERGE_FPC_FEE_BIPS || "20")
  const mergeValiditySeconds = Number(process.env.MERGE_FPC_VALIDITY_SECONDS || "300")
  const mergeGasBufferPercent = Number(process.env.MERGE_FPC_GAS_BUFFER_PERCENT || "10")

  const mergeRateNum = BigInt(process.env.MERGE_FPC_RATE_NUM || "1")
  const mergeRateDen = BigInt(process.env.MERGE_FPC_RATE_DEN || "1")
  const mergeStaticProvider = new StaticPriceProvider(mergeRateNum, mergeRateDen)
  const mergeUseLivePrice = process.env.MERGE_FPC_USE_LIVE_PRICE === "true"
  const mergePriceProvider =
    mergeUseLivePrice && process.env.COIN_GECKO_API_KEY
      ? new CoinGeckoPriceProvider(process.env.COIN_GECKO_API_KEY, mergeStaticProvider)
      : mergeStaticProvider

  const l1PublicClient = createPublicClient({
    chain: foundry,
    transport: http(process.env.L1_RPC_URL || "http://localhost:8545"),
  })

  const enrollmentClient = new EnrollmentPortalClient(
    l1PublicClient,
    (process.env.ENROLLMENT_PORTAL_ADDRESS || "0x0") as `0x${string}`,
  )

  const mergeOperatorAddress = process.env.MERGE_FPC_OPERATOR_ADDRESS
    ? AztecAddress.fromString(process.env.MERGE_FPC_OPERATOR_ADDRESS)
    : mergeFpcAddress

  const mergeFPCService = new MergeFPCService(
    mergeSigner,
    mergeFpcAddress,
    mergePriceProvider,
    mergeFeeBips,
    mergeValiditySeconds,
    enrollmentClient,
    mergeGasBufferPercent,
    mergeOperatorAddress,
  )
  app.use("/fees/api/fpc", createMergeFPCRouter(mergeFPCService))
  logger.log("MergeFPC routes enabled")
}

// Health check
app.get("/fees/api/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() })
})

app.listen(PORT, () => {
  logger.log(`Fees service running on port ${PORT}`)
})

export default app
