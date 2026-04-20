/**
 * Bridge Relayer Server
 *
 * Endpoints:
 *   GET  /health              - Health check
 *   GET  /balance/:eoaAddress - ERC20 balance of deposit EOA
 *   POST /sweep               - Queue stealth CREATE2 sweep+claim job, returns jobId
 *   GET  /sweep/:jobId        - Poll sweep job status
 *   POST /withdraw            - Queue L2→L1 withdrawal job, returns jobId
 *   GET  /withdraw/:jobId     - Poll withdrawal job status
 *
 * Environment Variables:
 *   RELAYER_PRIVATE_KEY - Relayer L1 private key (required)
 *   PORTAL_ADDRESS      - ObsidionTokenPortal address (required)
 *   L1_TOKEN_ADDRESS    - L1 ERC20 token address (required)
 *   DATABASE_URL        - Postgres connection string (required, or PG* fallback vars)
 *   L1_RPC_URL          - L1 RPC URL (default: http://localhost:8545)
 *   AZTEC_NODE_URL      - Aztec node URL (default: http://localhost:8080)
 *   L1_CHAIN_ID         - L1 chain ID as bigint string (default: 31337)
 *   PORT                - Server port (default: 3457)
 *   IS_SANDBOX          - "true" for sandbox mode, "false" for testnet (default: true)
 */

import express from "express"
import type { Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { pathToFileURL } from "url"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { createLogger } from "@aztec/foundation/log"
import { foundry, mainnet, sepolia } from "viem/chains"
import type { Chain } from "viem"
import type { Address, Hex } from "viem"
import { JobQueue } from "./src/JobQueue.js"
import { BridgeService } from "./src/BridgeService.js"
import { createRelayerBackend } from "./src/createRelayerBackend.js"
import { createPool } from "./src/db/pool.js"
import { migrate } from "./src/db/migrate.js"
import { PgRelayerStore } from "./src/db/PgRelayerStore.js"
import type { IRelayerStore } from "./src/db/IRelayerStore.js"
import { createHealthRouter } from "./src/routes/health.js"
import { createSweepRouter } from "./src/routes/sweep.js"
import { createWithdrawRouter } from "./src/routes/withdraw.js"
import { recoverIncompleteJobs } from "./src/recoverIncompleteJobs.js"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
} from "@obsidion/sdk"

dotenv.config({ path: [".env", "../.env"] })

// ── Configuration ─────────────────────────────────────────────────────────────

const PORT = parseInt(process.env.PORT ?? "3457", 10)
const NETWORK = (process.env.NETWORK ?? "sandbox") as "sandbox" | "testnet" | "mainnet"
const IS_SANDBOX = NETWORK === "sandbox"
const RELAYER_PRIVATE_KEY = (
  process.env.RELAYER_PRIVATE_KEY ??
  (IS_SANDBOX ? process.env.RELAYER_PRIVATE_KEY_SANDBOX : process.env.RELAYER_PRIVATE_KEY_TESTNET)
) as Hex | undefined
const L1_RPC_URL =
  process.env.L1_RPC_URL ??
  (IS_SANDBOX ? process.env.L1_RPC_URL_SANDBOX : process.env.L1_RPC_URL_TESTNET) ??
  "http://localhost:8545"
const AZTEC_NODE_URL = process.env.AZTEC_NODE_URL ?? "http://localhost:8080"
const L1_CHAIN_ID = BigInt(process.env.L1_CHAIN_ID ?? "31337")

/**
 * Pick the viem chain object for the configured L1_CHAIN_ID. The old
 * `L1_CHAIN_ID === 11155111n ? sepolia : foundry` ternary silently routed
 * mainnet (chain id 1) to foundry — this switch makes the intent explicit
 * and surfaces misconfiguration loudly instead of using the wrong chain.
 */
function pickL1Chain(chainId: bigint): Chain {
  switch (chainId) {
    case 1n:
      return mainnet
    case 11155111n:
      return sepolia
    case 31337n:
      return foundry
    default:
      throw new Error(
        `Unknown L1_CHAIN_ID ${chainId}. Add it to pickL1Chain in bridge-relayer/app.ts.`,
      )
  }
}
const ADMIN_SECRET_KEY = process.env.ADMIN_SECRET_KEY as string
const RELAYER_SECRET_KEY = process.env.RELAYER_SECRET_KEY as string | undefined
const LOG_SCAN_CHUNK_BLOCKS = process.env.LOG_SCAN_CHUNK_BLOCKS
  ? parseInt(process.env.LOG_SCAN_CHUNK_BLOCKS, 10)
  : undefined
const LOG_SCAN_LOOKBACK_BLOCKS = process.env.LOG_SCAN_LOOKBACK_BLOCKS
  ? parseInt(process.env.LOG_SCAN_LOOKBACK_BLOCKS, 10)
  : undefined

// ── App factory ───────────────────────────────────────────────────────────────

/**
 * Create and configure the Express application.
 *
 * Accepts an already-initialized BridgeService and IRelayerStore so that tests
 * can inject pre-configured instances without triggering env-var checks.
 */
export function createApp(
  bridgeService: BridgeService,
  store: IRelayerStore,
  // Sweep concurrency is intentionally 1: every sweep tx is signed by the
  // same relayer EOA, so running them in parallel races on the on-chain
  // nonce — the loser gets stuck in the mempool and waitForTransactionReceipt
  // hangs forever. Serializing the queue trades throughput for correctness,
  // which is the right tradeoff for a single-instance deployment.
  sweepQueue = new JobQueue(1, store),
  withdrawQueue = new JobQueue(50, store),
  feePaymentMethod?: any,
): Express {
  const app: Express = express()

  // CORS: `origin: true` reflects whatever Origin the caller sends back, so
  // combined with `credentials: true` it's effectively open. Drive the
  // allowlist from env (comma-separated) so production can lock this down.
  // Default falls back to `origin: true` ONLY when RELAYER_ALLOWED_ORIGINS
  // is unset AND NODE_ENV !== "production" — easier local development.
  const allowedOrigins = (process.env.RELAYER_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean)
  const prod = process.env.NODE_ENV === "production"
  const corsOrigin: boolean | string | string[] =
    allowedOrigins.length > 0
      ? allowedOrigins
      : prod
        ? false // production without an allowlist = reject all cross-origin
        : true

  app.use(
    cors({
      credentials: true,
      origin: corsOrigin,
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      preflightContinue: false,
      optionsSuccessStatus: 204,
    }),
  )

  app.use(express.json())

  // ── Routes ─────────────────────────────────────────────────────────────────

  app.use(createHealthRouter({ bridgeService }))
  app.use("/sweep", createSweepRouter({ store, bridgeService, sweepQueue, feePaymentMethod }))
  app.use("/withdraw", createWithdrawRouter({ store, bridgeService, withdrawQueue }))

  return app
}

// ── Startup ───────────────────────────────────────────────────────────────────

async function main() {
  const logger = createLogger("RelayerApp")

  logger.info("=".repeat(60))
  logger.info("Bridge Relayer Server")
  logger.info("=".repeat(60))

  if (!ADMIN_SECRET_KEY) throw new Error("ADMIN_SECRET_KEY env var is required")

  // ── L1/L2 addresses from ContractService (address registry) ───────────────

  const registryUrl = process.env.ADDRESS_REGISTRY_URL
  const csStorage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, NETWORK)
  const cs = ContractService.getInstance(csStorage, undefined, undefined, NETWORK, undefined, registryUrl)
  const l1 = await cs.getL1Addresses()
  logger.info(`L1 addresses loaded from ContractService (${NETWORK})`)

  const PORTAL_ADDRESS = l1.portal as Address
  const L1_TOKEN_ADDRESS = l1.token as Address
  const FACTORY_ADDRESS = (l1.factory || undefined) as Address | undefined

  // L2 addresses from ContractService (stored in versioned section of registry)
  await cs.fetchAddressesForRegistry()
  const l2BridgeAddr = await cs.getContractAddress("obsidionTokenBridge")
  const l2TokenAddr = await cs.getContractAddress("USDC")
  const sponsoredFpcAddr = await cs.getContractAddress("sponsorFPC")
  ContractService.resetInstance()

  const L2_BRIDGE_ADDRESS = l2BridgeAddr ?? undefined
  const L2_TOKEN_ADDRESS = l2TokenAddr ?? undefined
  logger.info(`L2 bridge: ${L2_BRIDGE_ADDRESS ?? "not set"}, L2 token: ${L2_TOKEN_ADDRESS ?? "not set"}`)

  // ── Database setup ─────────────────────────────────────────────────────────

  const pool = createPool()
  logger.info("Running database migrations...")
  await migrate(pool)
  logger.info("Migrations complete")

  const store = new PgRelayerStore(pool)

  // ── BridgeService setup ────────────────────────────────────────────────────

  const { bridgeService, sponsoredFeePaymentMethod } = await createRelayerBackend(
    {
      aztecNodeUrl: AZTEC_NODE_URL,
      relayerPrivateKey: RELAYER_PRIVATE_KEY,
      l1RpcUrl: L1_RPC_URL,
      l1ChainId: L1_CHAIN_ID,
      l1Chain: pickL1Chain(L1_CHAIN_ID),
      portalAddress: PORTAL_ADDRESS,
      tokenAddress: L1_TOKEN_ADDRESS,
      l2BridgeAddress: L2_BRIDGE_ADDRESS,
      l2TokenAddress: L2_TOKEN_ADDRESS,
      l2TimeoutSeconds: 2400,
      network: NETWORK,
      factoryAddress: FACTORY_ADDRESS,
      adminSecretKey: ADMIN_SECRET_KEY,
      relayerSecretKey: RELAYER_SECRET_KEY,
      sponsoredFpcAddress: sponsoredFpcAddr?.toString(),
      logScanChunkBlocks: LOG_SCAN_CHUNK_BLOCKS,
      logScanLookbackBlocks: LOG_SCAN_LOOKBACK_BLOCKS,
    },
    store,
  )

  const relayerAddress = bridgeService.getRelayerAddress()
  logger.info("BridgeService initialized", {
    portalAddress: PORTAL_ADDRESS,
    tokenAddress: L1_TOKEN_ADDRESS,
    network: NETWORK,
    relayer: relayerAddress,
    registry: registryUrl ?? "(default)",
  })

  // ── Queue setup ────────────────────────────────────────────────────────────

  // Sweep concurrency is intentionally 1 — see createApp() comment.
  const sweepQueue = new JobQueue(1, store)
  const withdrawQueue = new JobQueue(50, store)

  await recoverIncompleteJobs(store, sweepQueue, withdrawQueue, bridgeService, sponsoredFeePaymentMethod, logger)

  // ── HTTP server ────────────────────────────────────────────────────────────

  const app = createApp(bridgeService, store, sweepQueue, withdrawQueue, sponsoredFeePaymentMethod)

  const server = app.listen(PORT, () => {
    logger.info(`Server listening on http://localhost:${PORT}`)
    logger.info("Endpoints:")
    logger.info("  GET  /health               - Health check")
    logger.info("  GET  /balance/:eoaAddress  - Check balance")
    logger.info("  POST /sweep                - Queue stealth CREATE2 sweep+claim job")
    logger.info("  GET  /sweep/:jobId         - Poll sweep job")
    logger.info("  POST /withdraw             - Queue L2→L1 withdrawal job")
    logger.info("  GET  /withdraw/:jobId      - Poll withdrawal job")
  })

  // ── Graceful shutdown ──────────────────────────────────────────────────────

  const SHUTDOWN_TIMEOUT_MS = 30_000

  async function shutdown(signal: string): Promise<void> {
    logger.info(`Received ${signal} — shutting down gracefully`)

    // Stop accepting new connections
    server.close()

    // Wait for in-flight workers to finish (with timeout)
    const deadline = Date.now() + SHUTDOWN_TIMEOUT_MS
    while (
      (sweepQueue.runningCount > 0 || withdrawQueue.runningCount > 0) &&
      Date.now() < deadline
    ) {
      await new Promise<void>((resolve) => setTimeout(resolve, 200))
    }

    if (sweepQueue.runningCount > 0 || withdrawQueue.runningCount > 0) {
      logger.warn(
        `Shutdown timeout reached — ${
          sweepQueue.runningCount + withdrawQueue.runningCount
        } worker(s) still running`,
      )
    }

    await store.close()
    logger.info("Store closed — exiting")
    process.exit(0)
  }

  process.once("SIGINT", () => void shutdown("SIGINT"))
  process.once("SIGTERM", () => void shutdown("SIGTERM"))
}

// ── Entry point ───────────────────────────────────────────────────────────────

// Only run when executed directly (not imported in tests)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    createLogger("RelayerApp").error("Failed to start server", error)
    process.exit(1)
  })
}

export default createApp
