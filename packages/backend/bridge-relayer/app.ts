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
 *   POLICY_ADDRESS      - BridgePolicy address (required)
 *   L1_RPC_URL          - L1 RPC URL (default: http://localhost:8545)
 *   AZTEC_NODE_URL      - Aztec node URL (default: http://localhost:8080)
 *   L1_CHAIN_ID         - L1 chain ID as bigint string (default: 31337)
 *   PORT                - Server port (default: 3457)
 *   NETWORK             - "sandbox" | "testnet" | "mainnet" (default: sandbox)
 */

import express from "express"
import type { Express, Request, Response } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { pathToFileURL } from "url"
import { randomUUID } from "crypto"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { foundry, sepolia } from "viem/chains"
import { ContractService, NodeContractServiceStorage, CONTRACT_SERVICE_VERSION } from "@obsidion/contracts"
import { JobQueue, type Job } from "./src/JobQueue.js"
import { relayerState } from "./src/RelayerState.js"
import { BridgeService } from "./src/BridgeService.js"
import { createRelayerBackend } from "./src/createRelayerBackend.js"

dotenv.config({ path: [".env", "../.env"] })

// ── Configuration ─────────────────────────────────────────────────────────────

const PORT = parseInt(process.env.PORT ?? "3457", 10)
const NETWORK = (process.env.NETWORK ?? "sandbox") as "sandbox" | "testnet" | "mainnet"
const IS_SANDBOX = NETWORK === "sandbox"
const RELAYER_PRIVATE_KEY = (
  process.env.RELAYER_PRIVATE_KEY ??
  (IS_SANDBOX ? process.env.RELAYER_PRIVATE_KEY_SANDBOX : process.env.RELAYER_PRIVATE_KEY_TESTNET)
) as `0x${string}`
const L1_RPC_URL =
  process.env.L1_RPC_URL ??
  (IS_SANDBOX ? process.env.L1_RPC_URL_SANDBOX : process.env.L1_RPC_URL_TESTNET) ??
  "http://localhost:8545"
const AZTEC_NODE_URL = process.env.AZTEC_NODE_URL ?? "http://localhost:8080"
const L1_CHAIN_ID = BigInt(process.env.L1_CHAIN_ID ?? "31337")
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
 * Accepts an already-initialized BridgeService so that tests can inject a
 * pre-configured instance without triggering env-var checks.
 */
export function createApp(
  injectedBridgeService: BridgeService,
  // Sweep concurrency is intentionally 1: every sweep tx is signed by the
  // same relayer EOA, so running them in parallel races on the on-chain
  // nonce — the loser gets stuck in the mempool and waitForTransactionReceipt
  // hangs forever. Serializing the queue trades throughput for correctness,
  // which is the right tradeoff for a single-instance deployment.
  sweepQueue = new JobQueue(1),
  withdrawQueue = new JobQueue(50),
  feePaymentMethod?: any,
): Express {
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

  app.use(express.json())

  // ── Helpers ─────────────────────────────────────────────────────────────────

  function jobResponse(job: Job) {
    return {
      jobId: job.id,
      status: job.status,
      ...(job.phase !== undefined ? { phase: job.phase } : {}),
      ...(job.result !== undefined ? { result: job.result } : {}),
      ...(job.error !== undefined ? { error: job.error } : {}),
    }
  }

  // ── Endpoints ───────────────────────────────────────────────────────────────

  app.get("/health", (_req: Request, res: Response) => {
    res.json({
      status: "ok",
      message: "Bridge relayer service is running",
      bridgeServiceReady: true,
    })
  })

  /** GET /relayer-address — returns the L2 account that sends claim_private txs.
   *  Clients register this as a sender to discover incoming notes. */
  app.get("/relayer-address", (_req: Request, res: Response) => {
    res.json({ address: injectedBridgeService.getRelayerAddress() })
  })

  /**
   * GET /balance/:eoaAddress
   * Returns ERC20 balance of the deposit EOA.
   */
  app.get("/balance/:eoaAddress", async (req: Request, res: Response) => {
    const raw = req.params.eoaAddress
    const eoaAddress = typeof raw === "string" ? raw : raw?.[0]
    if (!eoaAddress?.match(/^0x[a-fA-F0-9]{40}$/)) {
      res.status(400).json({ error: "Invalid eoaAddress" })
      return
    }

    try {
      const balance = await injectedBridgeService.getDepositBalance(eoaAddress as `0x${string}`)
      res.json({ eoaAddress, balance: balance.toString() })
    } catch (err) {
      console.error("[GET /balance] error:", err)
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // ── Sweep endpoint ──────────────────────────────────────────────────────────

  /**
   * POST /sweep
   * Queue a stealth CREATE2 sweep+claim job. Returns jobId immediately.
   *
   * The deposit address was computed off-chain via CREATE2. This endpoint
   * deploys the StealthDeposit contract (constructor auto-sweeps) and
   * claims on L2 using stealth parameters.
   */
  app.post("/sweep", async (req: Request, res: Response) => {
    const { salt, recipientHash, refundAddress, recipient, sharedSecret, stealthTag, nonce } =
      req.body

    if (!salt || !recipientHash || !refundAddress || !recipient || !sharedSecret || !stealthTag) {
      res.status(400).json({
        error:
          "Missing required fields: salt, recipientHash, refundAddress, recipient, sharedSecret, stealthTag",
      })
      return
    }

    const jobId = randomUUID()
    const job: Job = {
      id: jobId,
      type: "sweep",
      status: "pending",
      params: { salt, recipientHash, refundAddress, recipient },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    sweepQueue.addJob(job)
    relayerState.addJob(job)

    sweepQueue.enqueue(jobId, async () => {
      const recipientAddress = AztecAddress.fromString(recipient)

      await injectedBridgeService.registerBridgeContracts()

      const result = await injectedBridgeService.processDeposit(
        salt as `0x${string}`,
        recipientHash as `0x${string}`,
        refundAddress as `0x${string}`,
        recipientAddress,
        {
          recipient: recipientAddress,
          sharedSecret: sharedSecret as string,
          stealthTag: stealthTag as string,
          nonce: BigInt(nonce ?? "0"),
        },
        feePaymentMethod,
        (phase, partialResult) => {
          const current = sweepQueue.getJob(jobId)
          if (current) {
            current.phase = phase
            current.updatedAt = Date.now()
            if (partialResult) {
              current.result = { ...(current.result as Record<string, unknown>), ...partialResult }
            }
          }
        },
      )

      return {
        sweepTxHash: result.sweep.txHash,
        // claimReceipt is undefined when the L1→L2 message was already
        // nullified by a prior run. The job is still success — the gateway
        // marks the record swept based on status === "done".
        claimTxHash: result.claimReceipt
          ? result.claimReceipt.txHash.toString()
          : "(already-nullified)",
        claimAlreadyNullified: result.claimAlreadyNullified ?? false,
        amount: result.amount.toString(),
        depositAddress: result.sweep.depositAddress,
      }
    })

    res.json({ jobId, status: "pending" })
  })

  /**
   * GET /sweep/:jobId
   * Poll sweep job status. Works for both regular and stealth sweep jobs.
   */
  app.get("/sweep/:jobId", (req: Request, res: Response) => {
    const job = sweepQueue.getJob(req.params.jobId as string)
    if (!job) {
      res.status(404).json({ error: "Job not found" })
      return
    }
    res.json(jobResponse(job))
  })

  /**
   * POST /withdraw
   * Queue an L2→L1 withdrawal finalization. Returns jobId immediately.
   */
  app.post("/withdraw", async (req: Request, res: Response) => {
    const { blockNumber, amount, recipient, l2TxHash } = req.body

    if (blockNumber === undefined || !amount || !recipient || !l2TxHash) {
      res.status(400).json({ error: "Missing required fields: blockNumber, amount, recipient, l2TxHash" })
      return
    }

    const jobId = randomUUID()
    const job: Job = {
      id: jobId,
      type: "withdraw",
      status: "pending",
      params: { blockNumber, amount, recipient },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    withdrawQueue.addJob(job)

    withdrawQueue.enqueue(jobId, async () => {
      const txHash = await injectedBridgeService.withdrawFromL1({
        blockNumber: Number(blockNumber),
        amount: BigInt(amount),
        recipient: recipient as `0x${string}`,
        l2TxHash: l2TxHash as string,
      })

      return {
        recipient,
        amount,
        txHash,
      }
    })

    res.json({ jobId, status: "pending" })
  })

  /**
   * GET /withdraw/:jobId
   * Poll withdrawal job status.
   */
  app.get("/withdraw/:jobId", (req: Request, res: Response) => {
    const job = withdrawQueue.getJob(req.params.jobId as string)
    if (!job) {
      res.status(404).json({ error: "Job not found" })
      return
    }
    res.json(jobResponse(job))
  })

  return app
}

// ── Startup ───────────────────────────────────────────────────────────────────

async function main() {
  console.log("=".repeat(60))
  console.log("Bridge Relayer Server")
  console.log("=".repeat(60))

  if (!RELAYER_PRIVATE_KEY) throw new Error("RELAYER_PRIVATE_KEY env var is required")
  if (!ADMIN_SECRET_KEY) throw new Error("ADMIN_SECRET_KEY env var is required")

  // L1 addresses: from ContractService (address registry is the source of truth)
  const registryUrl = process.env.ADDRESS_REGISTRY_URL
  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, NETWORK)
  const cs = ContractService.getInstance(storage, undefined, undefined, NETWORK, undefined, registryUrl)
  const l1 = await cs.getL1Addresses()
  console.log(`  L1 addresses loaded from ContractService (${NETWORK})`)

  const PORTAL_ADDRESS = l1.portal as `0x${string}`
  const L1_TOKEN_ADDRESS = l1.token as `0x${string}`
  const FACTORY_ADDRESS = l1.factory as `0x${string}` | undefined

  // L2 addresses from ContractService (stored in versioned section of registry)
  await cs.fetchAddressesForRegistry()
  const l2BridgeAddr = await cs.getContractAddress("obsidionTokenBridge")
  const l2TokenAddr = await cs.getContractAddress("USDC")
  const sponsoredFpcAddr = await cs.getContractAddress("sponsorFPC")
  ContractService.resetInstance()
  const L2_BRIDGE_ADDRESS = l2BridgeAddr?.toString() as `0x${string}` | undefined
  const L2_TOKEN_ADDRESS = l2TokenAddr?.toString() as `0x${string}` | undefined
  console.log(`  L2 bridge: ${L2_BRIDGE_ADDRESS ?? "not set"}, L2 token: ${L2_TOKEN_ADDRESS ?? "not set"}`)

  const { bridgeService, sponsoredFeePaymentMethod } = await createRelayerBackend({
    aztecNodeUrl: AZTEC_NODE_URL,
    relayerPrivateKey: RELAYER_PRIVATE_KEY,
    l1RpcUrl: L1_RPC_URL,
    l1ChainId: L1_CHAIN_ID,
    l1Chain: L1_CHAIN_ID === 11155111n ? sepolia : foundry,
    portalAddress: PORTAL_ADDRESS,
    tokenAddress: L1_TOKEN_ADDRESS,
    l2BridgeAddress: L2_BRIDGE_ADDRESS,
    l2TokenAddress: L2_TOKEN_ADDRESS,
    l2TimeoutSeconds: 2400,
    isSandbox: IS_SANDBOX,
    factoryAddress: FACTORY_ADDRESS,
    adminSecretKey: ADMIN_SECRET_KEY,
    relayerSecretKey: RELAYER_SECRET_KEY,
    sponsoredFpcAddress: sponsoredFpcAddr?.toString(),
    logScanChunkBlocks: LOG_SCAN_CHUNK_BLOCKS,
    logScanLookbackBlocks: LOG_SCAN_LOOKBACK_BLOCKS,
  })

  const relayerAddress = bridgeService.getRelayerAddress()

  console.log(`BridgeService initialized`)
  console.log(`  L1 Portal:  ${PORTAL_ADDRESS}`)
  console.log(`  L1 Token:   ${L1_TOKEN_ADDRESS}`)
  console.log(`  L1 Factory: ${FACTORY_ADDRESS ?? "not set"}`)
  console.log(`  L2 Bridge:  ${L2_BRIDGE_ADDRESS ?? "not set"}`)
  console.log(`  L2 Token:   ${L2_TOKEN_ADDRESS ?? "not set"}`)
  console.log(`  Relayer:    ${relayerAddress}`)
  console.log(`  Network:    ${NETWORK}`)
  console.log(`  Registry:   ${registryUrl ?? "(default)"}`)

  const app = createApp(bridgeService, undefined, undefined, sponsoredFeePaymentMethod)

  app.listen(PORT, () => {
    console.log(`\nServer listening on http://localhost:${PORT}`)
    console.log("\nEndpoints:")
    console.log(`  GET  /health               - Health check`)
    console.log(`  GET  /balance/:eoaAddress  - Check balance`)
    console.log(`  POST /sweep                - Queue stealth CREATE2 sweep+claim job`)
    console.log(`  GET  /sweep/:jobId         - Poll sweep job`)
    console.log(`  POST /withdraw             - Queue L2→L1 withdrawal job`)
    console.log(`  GET  /withdraw/:jobId      - Poll withdrawal job`)
    console.log("\nPress Ctrl+C to stop\n")
  })
}

// ── Startup ───────────────────────────────────────────────────────────────────

// Only run when executed directly (not imported in tests)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error("Failed to start server:", error)
    process.exit(1)
  })
}

export default createApp
