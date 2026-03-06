/**
 * Bridge Relayer Server
 *
 * Endpoints:
 *   GET  /health              - Health check
 *   POST /setup               - Register deposit EOA (EIP-7702 + init)
 *   GET  /balance/:eoaAddress - ERC20 balance of deposit EOA
 *   POST /sweep               - Queue sweep+claim job, returns jobId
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
 *   IS_SANDBOX          - "true" for sandbox mode (default: true)
 */

import express from "express"
import type { Express, Request, Response } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { pathToFileURL } from "url"
import { randomUUID } from "crypto"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { foundry } from "viem/chains"
import { JobQueue, type Job } from "./src/JobQueue.js"
import { relayerState } from "./src/RelayerState.js"
import { BridgeService } from "./src/BridgeService.js"
import { L2Refunder, type L2RefunderConfig } from "./src/L2Refunder.js"
import { RefundScheduler } from "./src/RefundScheduler.js"
import { createRelayerBackend } from "./src/createRelayerBackend.js"
import type { SetupSignatures } from "@obsidion/l1-bridge"
import { registerContracts } from "./src/utils.js"

dotenv.config()

// ── Configuration ─────────────────────────────────────────────────────────────

const PORT = parseInt(process.env.PORT ?? "3457", 10)
const RELAYER_PRIVATE_KEY = process.env.RELAYER_PRIVATE_KEY as `0x${string}`
const PORTAL_ADDRESS = process.env.PORTAL_ADDRESS as `0x${string}`
const L1_TOKEN_ADDRESS = process.env.L1_TOKEN_ADDRESS as `0x${string}`
const POLICY_ADDRESS = process.env.POLICY_ADDRESS as `0x${string}`
const L2_BRIDGE_ADDRESS = process.env.L2_BRIDGE_ADDRESS as `0x${string}` | undefined
const L2_TOKEN_ADDRESS = process.env.L2_TOKEN_ADDRESS as `0x${string}` | undefined
const L1_RPC_URL = process.env.L1_RPC_URL ?? "http://localhost:8545"
const AZTEC_NODE_URL = process.env.AZTEC_NODE_URL ?? "http://localhost:8080"
const L1_CHAIN_ID = BigInt(process.env.L1_CHAIN_ID ?? "31337")
const IS_SANDBOX = (process.env.IS_SANDBOX ?? "true") === "true"
const FACTORY_ADDRESS = process.env.FACTORY_ADDRESS as `0x${string}` | undefined
const TWITTER_CONSUMER_KEY = process.env.TWITTER_CONSUMER_KEY ?? ""
const TWITTER_CONSUMER_SECRET = process.env.TWITTER_CONSUMER_SECRET ?? ""

// ── BridgeService (initialized async at startup) ──────────────────────────────

async function initBridgeService(): Promise<BridgeService> {
  if (!RELAYER_PRIVATE_KEY) throw new Error("RELAYER_PRIVATE_KEY env var is required")
  if (!PORTAL_ADDRESS) throw new Error("PORTAL_ADDRESS env var is required")
  if (!L1_TOKEN_ADDRESS) throw new Error("L1_TOKEN_ADDRESS env var is required")
  if (!POLICY_ADDRESS) throw new Error("POLICY_ADDRESS env var is required")

  const { bridgeService } = await createRelayerBackend({
    aztecNodeUrl: AZTEC_NODE_URL,
    relayerPrivateKey: RELAYER_PRIVATE_KEY,
    l1RpcUrl: L1_RPC_URL,
    l1ChainId: L1_CHAIN_ID,
    l1Chain: foundry,
    policyAddress: POLICY_ADDRESS,
    portalAddress: PORTAL_ADDRESS,
    tokenAddress: L1_TOKEN_ADDRESS,
    l2BridgeAddress: L2_BRIDGE_ADDRESS,
    l2TokenAddress: L2_TOKEN_ADDRESS,
    factoryAddress: FACTORY_ADDRESS,
    l2TimeoutSeconds: 2400, // 40 min max for proven block
    isSandbox: IS_SANDBOX,
  })

  console.log(`BridgeService initialized`)
  console.log(`  Portal: ${PORTAL_ADDRESS}`)
  console.log(`  Token: ${L1_TOKEN_ADDRESS}`)
  console.log(`  Sandbox: ${IS_SANDBOX}`)

  return bridgeService
}

// ── App factory ───────────────────────────────────────────────────────────────

/**
 * Create and configure the Express application.
 *
 * Accepts an already-initialized BridgeService so that tests can inject a
 * pre-configured instance without triggering env-var checks.
 */
export function createApp(
  injectedBridgeService: BridgeService,
  sweepQueue = new JobQueue(10),
  withdrawQueue = new JobQueue(50),
  refundScheduler?: RefundScheduler,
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

  /**
   * POST /setup
   * Register a deposit EOA. Client has already created the EIP-7702 signatures.
   */
  app.post("/setup", async (req: Request, res: Response) => {
    const { authorization, initSignature, eoaAddress, recipientHash, derivationIndex } = req.body

    if (!eoaAddress || !recipientHash || derivationIndex === undefined) {
      res
        .status(400)
        .json({ error: "Missing required fields: eoaAddress, recipientHash, derivationIndex" })
      return
    }

    try {
      const signatures: SetupSignatures = {
        authorization,
        initSignature,
        eoaAddress,
        recipientHash,
        derivationIndex,
      }

      const result = await injectedBridgeService.setupDepositEOA(signatures)

      relayerState.registerUser({
        eoaAddress: result.eoaAddress,
        recipientHash: result.recipientHash,
        derivationIndex,
        registeredAt: Date.now(),
      })

      res.json({
        eoaAddress: result.eoaAddress,
        recipientHash: result.recipientHash,
        txHash: result.txHash,
      })
    } catch (err) {
      console.error("[POST /setup] error:", err)
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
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

  /**
   * POST /sweep
   * Queue a sweep+claim job. Returns jobId immediately.
   */
  app.post("/sweep", async (req: Request, res: Response) => {
    const {
      eoaAddress,
      recipient,
      derivationIndex,
      claimPrivate,
      commitment,
      fromClaimable,
      untilClaimable,
      registryAddress,
      paylinkSecret,
      paylinkAmount,
      paylinkToken,
      paylinkType,
      senderHash,
      l1SenderAddress,
    } = req.body

    if (!eoaAddress || !recipient) {
      res.status(400).json({ error: "Missing required fields: eoaAddress, recipient" })
      return
    }

    console.log("req body:", req.body)

    // Validate the deposit EOA holds the correct token and amount before proceeding
    if (paylinkAmount) {
      try {
        const actualBalance = await injectedBridgeService.getDepositBalance(
          eoaAddress as `0x${string}`,
        )
        const expectedAmount = BigInt(paylinkAmount)
        if (actualBalance !== expectedAmount) {
          res.status(400).json({
            error: "deposit_mismatch",
            message:
              actualBalance === 0n
                ? "No balance of expected token found in deposit EOA — wrong token may have been sent"
                : "Deposited amount does not match expected paylink amount",
            actualBalance: actualBalance.toString(),
            expectedAmount: expectedAmount.toString(),
          })
          return
        }
      } catch (err) {
        console.error("[POST /sweep] balance check failed:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
        return
      }
    }

    // If the caller provides paylinkSecret, register the paylink contract on the
    // relayer's PXE now (synchronously, before the job is enqueued) so that the
    // L2 claim inside processDeposit can resolve it.
    //
    // Constructor args vary by type:
    //   Email (6 args): (amount, hash, token, registry_address, from_claimable, until_claimable)
    //   Twitter (5 args): (amount, hash, token, from_claimable, until_claimable)
    if (
      paylinkSecret &&
      paylinkAmount &&
      paylinkToken &&
      commitment &&
      fromClaimable &&
      untilClaimable
    ) {
      try {
        const resolvedType = paylinkType || "l1SendToEmail"
        let constructorArgs: unknown[]

        if (resolvedType === "l1TwitterTLS") {
          // Twitter: no registryAddress, includes senderHash
          constructorArgs = [
            BigInt(paylinkAmount),
            Fr.fromString(commitment),
            AztecAddress.fromString(paylinkToken),
            BigInt(fromClaimable),
            BigInt(untilClaimable),
            senderHash ? new Fr(BigInt(senderHash)) : Fr.ZERO,
          ]
        } else {
          // Email (default): includes registryAddress
          if (!registryAddress) {
            res.status(400).json({ error: "registryAddress is required for email paylinks" })
            return
          }
          constructorArgs = [
            BigInt(paylinkAmount),
            Fr.fromString(commitment),
            AztecAddress.fromString(paylinkToken),
            AztecAddress.fromString(registryAddress),
            BigInt(fromClaimable),
            BigInt(untilClaimable),
            senderHash ? new Fr(BigInt(senderHash)) : Fr.ZERO,
          ]
        }

        await injectedBridgeService.registerPaylinkContractBridge(
          Fr.fromString(paylinkSecret),
          constructorArgs,
          resolvedType,
        )
      } catch (err) {
        console.error("[POST /sweep] paylink registration failed:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
        return
      }
    }

    const jobId = randomUUID()
    const job: Job = {
      id: jobId,
      type: "sweep",
      status: "pending",
      params: { eoaAddress, recipient, derivationIndex, claimPrivate },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    sweepQueue.addJob(job)
    relayerState.addJob(job)

    sweepQueue.enqueue(jobId, async () => {
      const recipientAddress = AztecAddress.fromString(recipient)
      const derivIdx = BigInt(derivationIndex ?? "0")
      const shouldClaimPrivate = claimPrivate !== false

      await injectedBridgeService.registerBridgeContracts()

      const resolvedPaylinkType = paylinkType || "l1SendToEmail"

      const result = await injectedBridgeService.processDeposit(
        eoaAddress as `0x${string}`,
        recipientAddress,
        derivIdx,
        shouldClaimPrivate,
        {
          commitment: commitment ? new Fr(BigInt(commitment)) : Fr.ZERO,
          fromClaimable: fromClaimable ? BigInt(fromClaimable) : 0n,
          untilClaimable: untilClaimable
            ? BigInt(untilClaimable)
            : BigInt(Math.floor(Date.now() / 1000) + 86400),
          registryAddress: registryAddress
            ? AztecAddress.fromString(registryAddress)
            : AztecAddress.ZERO,
          senderHash: senderHash ? new Fr(BigInt(senderHash)) : Fr.ZERO,
          paylinkType: resolvedPaylinkType,
        },
      )

      // Store paylink record for refund tracking
      if (paylinkSecret && l1SenderAddress) {
        relayerState.addPaylink({
          id: jobId,
          paylinkAddress: recipient,
          paylinkSecret,
          paylinkType: resolvedPaylinkType,
          constructorArgs: JSON.stringify({
            paylinkAmount,
            commitment,
            paylinkToken,
            registryAddress,
            fromClaimable,
            untilClaimable,
            senderHash,
          }),
          untilClaimable: Number(untilClaimable),
          fromClaimable: Number(fromClaimable),
          amount: String(paylinkAmount),
          l1SenderAddress,
          senderHash: senderHash || "",
          tokenAddress: paylinkToken,
          bridgeAddress: (await injectedBridgeService.getBridgeAddress()).toString(),
          l1ChainId: String(L1_CHAIN_ID),
          portalAddress: PORTAL_ADDRESS,
          claimBlockNumber: result.claimReceipt.blockNumber,
          status: "active",
          createdAt: Date.now(),
        })
      }

      return {
        sweepTxHash: result.sweep.txHash,
        claimTxHash: result.claimReceipt.txHash.toString(),
        amount: result.amount.toString(),
      }
    })

    res.json({ jobId, status: "pending" })
  })

  // TODO: rethink the paylink stuff with procos approach

  /**
   * POST /sweep-stealth
   * Queue a stealth CREATE2 sweep+claim job. Returns jobId immediately.
   *
   * The deposit address was computed off-chain via CREATE2. This endpoint
   * deploys the StealthDeposit contract (constructor auto-sweeps) and
   * claims on L2 using stealth parameters.
   */
  app.post("/sweep-stealth", async (req: Request, res: Response) => {
    const {
      depositAddress,
      salt,
      recipientHash,
      refundAddress,
      recipient,
      ephemeralPubKey,
      stealthTag,
      sharedSecret,
      nonce,
      commitment,
      fromClaimable,
      untilClaimable,
      registryAddress,
      paylinkSecret,
      paylinkAmount,
      paylinkToken,
      paylinkType,
      senderHash,
      l1SenderAddress,
    } = req.body

    if (!salt || !recipientHash || !refundAddress || !recipient || !stealthTag || !sharedSecret) {
      res.status(400).json({
        error:
          "Missing required fields: salt, recipientHash, refundAddress, recipient, stealthTag, sharedSecret",
      })
      return
    }

    // Register paylink contract on PXE if needed
    if (
      paylinkSecret &&
      paylinkAmount &&
      paylinkToken &&
      commitment &&
      fromClaimable &&
      untilClaimable
    ) {
      try {
        const resolvedType = paylinkType || "l1SendToEmail"
        let constructorArgs: unknown[]

        if (resolvedType === "l1TwitterTLS") {
          constructorArgs = [
            BigInt(paylinkAmount),
            Fr.fromString(commitment),
            AztecAddress.fromString(paylinkToken),
            BigInt(fromClaimable),
            BigInt(untilClaimable),
            senderHash ? new Fr(BigInt(senderHash)) : Fr.ZERO,
          ]
        } else {
          if (!registryAddress) {
            res.status(400).json({ error: "registryAddress is required for email paylinks" })
            return
          }
          constructorArgs = [
            BigInt(paylinkAmount),
            Fr.fromString(commitment),
            AztecAddress.fromString(paylinkToken),
            AztecAddress.fromString(registryAddress),
            BigInt(fromClaimable),
            BigInt(untilClaimable),
            senderHash ? new Fr(BigInt(senderHash)) : Fr.ZERO,
          ]
        }

        await injectedBridgeService.registerPaylinkContractBridge(
          Fr.fromString(paylinkSecret),
          constructorArgs,
          resolvedType,
        )
      } catch (err) {
        console.error("[POST /sweep-stealth] paylink registration failed:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
        return
      }
    }

    const jobId = randomUUID()
    const job: Job = {
      id: jobId,
      type: "sweep-stealth",
      status: "pending",
      params: { depositAddress, salt, recipientHash, refundAddress, recipient, stealthTag, nonce },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    sweepQueue.addJob(job)
    relayerState.addJob(job)

    sweepQueue.enqueue(jobId, async () => {
      const recipientAddress = AztecAddress.fromString(recipient)
      const resolvedPaylinkType = paylinkType || "direct"

      await injectedBridgeService.registerBridgeContracts()

      const paylinkParams =
        resolvedPaylinkType !== "direct"
          ? {
              commitment: commitment ? new Fr(BigInt(commitment)) : Fr.ZERO,
              fromClaimable: fromClaimable ? BigInt(fromClaimable) : 0n,
              untilClaimable: untilClaimable
                ? BigInt(untilClaimable)
                : BigInt(Math.floor(Date.now() / 1000) + 86400),
              registryAddress: registryAddress
                ? AztecAddress.fromString(registryAddress)
                : AztecAddress.ZERO,
              senderHash: senderHash ? new Fr(BigInt(senderHash)) : Fr.ZERO,
              paylinkType: resolvedPaylinkType as import("@obsidion/sdk").ContractName,
            }
          : undefined

      const result = await injectedBridgeService.processStealthDeposit(
        salt as `0x${string}`,
        recipientHash as `0x${string}`,
        refundAddress as `0x${string}`,
        recipientAddress,
        sharedSecret,
        stealthTag,
        BigInt(nonce ?? "0"),
        paylinkParams,
        resolvedPaylinkType,
      )

      // Store paylink record for refund tracking
      if (paylinkSecret && l1SenderAddress) {
        relayerState.addPaylink({
          id: jobId,
          paylinkAddress: recipient,
          paylinkSecret,
          paylinkType: resolvedPaylinkType,
          constructorArgs: JSON.stringify({
            paylinkAmount,
            commitment,
            paylinkToken,
            registryAddress,
            fromClaimable,
            untilClaimable,
            senderHash,
          }),
          untilClaimable: Number(untilClaimable),
          fromClaimable: Number(fromClaimable),
          amount: String(paylinkAmount),
          l1SenderAddress,
          senderHash: senderHash || "",
          tokenAddress: paylinkToken,
          bridgeAddress: (await injectedBridgeService.getBridgeAddress()).toString(),
          l1ChainId: String(L1_CHAIN_ID),
          portalAddress: PORTAL_ADDRESS,
          claimBlockNumber: result.claimReceipt.blockNumber,
          status: "active",
          createdAt: Date.now(),
        })
      }

      return {
        sweepTxHash: result.sweep.txHash,
        claimTxHash: result.claimReceipt.txHash.toString(),
        amount: result.amount.toString(),
        depositAddress: result.sweep.eoaAddress,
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
    const { blockNumber, amount, recipient } = req.body

    if (blockNumber === undefined || !amount || !recipient) {
      res.status(400).json({ error: "Missing required fields: blockNumber, amount, recipient" })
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
    relayerState.addJob(job)

    withdrawQueue.enqueue(jobId, async () => {
      const txHash = await injectedBridgeService.withdrawFromL1({
        blockNumber: Number(blockNumber),
        amount: BigInt(amount),
        recipient: recipient as `0x${string}`,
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

  // ── Paylink Endpoints ─────────────────────────────────────────────────────

  /**
   * GET /paylinks
   * List all tracked paylinks with status.
   */
  app.get("/paylinks", (_req: Request, res: Response) => {
    res.json(relayerState.listPaylinks())
  })

  /**
   * GET /paylinks/:address
   * Get a single paylink by address.
   */
  app.get("/paylinks/:address", (req: Request, res: Response) => {
    const record = relayerState.getPaylink(req.params.address as string)
    if (!record) {
      res.status(404).json({ error: "Paylink not found" })
      return
    }
    res.json(record)
  })

  /**
   * POST /paylinks/:address/refund
   * Manually trigger a refund for a specific paylink.
   */
  app.post("/paylinks/:address/refund", async (req: Request, res: Response) => {
    if (!refundScheduler) {
      res.status(503).json({ error: "Refund scheduler not configured" })
      return
    }

    const record = relayerState.getPaylink(req.params.address as string)
    if (!record) {
      res.status(404).json({ error: "Paylink not found" })
      return
    }
    if (record.status !== "active" && record.status !== "failed") {
      res.status(400).json({ error: `Cannot refund paylink with status: ${record.status}` })
      return
    }

    res.json({ status: "refund_queued", paylinkAddress: record.paylinkAddress })

    // Process asynchronously
    // The refund scheduler's processRefund is private, so we trigger a manual tick
    // by temporarily updating the record to re-trigger
    relayerState.updatePaylink(record.paylinkAddress, { status: "active" })
  })

  // ── Twitter OAuth Proxy ──────────────────────────────────────────────────
  // Twitter's API does not support browser CORS, so we proxy the OAuth
  // request_token and access_token calls through the relayer.

  /**
   * POST /twitter/request_token
   * Body: { callbackUrl: string }
   * Proxies OAuth 1.0a request_token to Twitter and returns the response.
   */
  app.post("/twitter/request_token", async (req: Request, res: Response) => {
    console.log("TWITTER_CONSUMER_KEY", TWITTER_CONSUMER_KEY)
    console.log("TWITTER_CONSUMER_SECRET", TWITTER_CONSUMER_SECRET)

    if (!TWITTER_CONSUMER_KEY || !TWITTER_CONSUMER_SECRET) {
      res.status(503).json({ error: "Twitter OAuth not configured" })
      return
    }

    try {
      const { callbackUrl } = req.body
      if (!callbackUrl) {
        res.status(400).json({ error: "Missing callbackUrl" })
        return
      }

      const { default: OAuth } = await import("oauth-1.0a")
      const { default: CryptoJS } = await import("crypto-js")

      const oauth = new OAuth({
        consumer: { key: TWITTER_CONSUMER_KEY, secret: TWITTER_CONSUMER_SECRET },
        signature_method: "HMAC-SHA1",
        hash_function(baseString: string, key: string) {
          return CryptoJS.HmacSHA1(baseString, key).toString(CryptoJS.enc.Base64)
        },
      })

      const url = "https://api.twitter.com/oauth/request_token"
      const requestData = { url, method: "POST", data: { oauth_callback: callbackUrl } }
      const authHeader = oauth.toHeader(oauth.authorize(requestData))

      const twitterRes = await fetch(url, {
        method: "POST",
        headers: {
          "Authorization": authHeader.Authorization,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: `oauth_callback=${encodeURIComponent(callbackUrl)}`,
      })

      if (!twitterRes.ok) {
        const text = await twitterRes.text()
        res.status(twitterRes.status).json({ error: text })
        return
      }

      const body = await twitterRes.text()
      res.json({ body })
    } catch (err) {
      console.error("[POST /twitter/request_token] error:", err)
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  /**
   * POST /twitter/access_token
   * Body: { oauthToken, oauthTokenSecret, oauthVerifier }
   * Proxies OAuth 1.0a access_token exchange to Twitter.
   */
  app.post("/twitter/access_token", async (req: Request, res: Response) => {
    if (!TWITTER_CONSUMER_KEY || !TWITTER_CONSUMER_SECRET) {
      res.status(503).json({ error: "Twitter OAuth not configured" })
      return
    }

    try {
      const { oauthToken, oauthTokenSecret, oauthVerifier } = req.body
      if (!oauthToken || !oauthTokenSecret || !oauthVerifier) {
        res.status(400).json({ error: "Missing oauthToken, oauthTokenSecret, or oauthVerifier" })
        return
      }

      const { default: OAuth } = await import("oauth-1.0a")
      const { default: CryptoJS } = await import("crypto-js")

      const oauth = new OAuth({
        consumer: { key: TWITTER_CONSUMER_KEY, secret: TWITTER_CONSUMER_SECRET },
        signature_method: "HMAC-SHA1",
        hash_function(baseString: string, key: string) {
          return CryptoJS.HmacSHA1(baseString, key).toString(CryptoJS.enc.Base64)
        },
      })

      const url = "https://api.twitter.com/oauth/access_token"
      const requestData = { url, method: "POST" }
      const token = { key: oauthToken, secret: oauthTokenSecret }
      const authHeader = oauth.toHeader(oauth.authorize(requestData, token))

      const twitterRes = await fetch(url, {
        method: "POST",
        headers: {
          "Authorization": authHeader.Authorization,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: `oauth_verifier=${encodeURIComponent(oauthVerifier)}`,
      })

      if (!twitterRes.ok) {
        const text = await twitterRes.text()
        res.status(twitterRes.status).json({ error: text })
        return
      }

      const body = await twitterRes.text()
      res.json({ body })
    } catch (err) {
      console.error("[POST /twitter/access_token] error:", err)
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // Start refund scheduler if configured
  if (refundScheduler) {
    refundScheduler.start()
  }

  return app
}

// ── Startup ───────────────────────────────────────────────────────────────────

async function main() {
  console.log("=".repeat(60))
  console.log("Bridge Relayer Server")
  console.log("=".repeat(60))

  let relayerResult: Awaited<ReturnType<typeof createRelayerBackend>> | undefined

  try {
    if (!RELAYER_PRIVATE_KEY) throw new Error("RELAYER_PRIVATE_KEY env var is required")
    if (!PORTAL_ADDRESS) throw new Error("PORTAL_ADDRESS env var is required")
    if (!L1_TOKEN_ADDRESS) throw new Error("L1_TOKEN_ADDRESS env var is required")
    if (!POLICY_ADDRESS) throw new Error("POLICY_ADDRESS env var is required")

    relayerResult = await createRelayerBackend({
      aztecNodeUrl: AZTEC_NODE_URL,
      relayerPrivateKey: RELAYER_PRIVATE_KEY,
      l1RpcUrl: L1_RPC_URL,
      l1ChainId: L1_CHAIN_ID,
      l1Chain: foundry,
      policyAddress: POLICY_ADDRESS,
      portalAddress: PORTAL_ADDRESS,
      tokenAddress: L1_TOKEN_ADDRESS,
      l2BridgeAddress: L2_BRIDGE_ADDRESS,
      l2TokenAddress: L2_TOKEN_ADDRESS,
      l2TimeoutSeconds: 2400,
      isSandbox: IS_SANDBOX,
    })
  } catch (err) {
    console.warn(`[startup] BridgeService init failed: ${err}`)
    process.exit(1)
  }

  const { bridgeService, backend, adminAccount, sponsoredFeePaymentMethod, contractService } =
    relayerResult

  console.log(`BridgeService initialized`)
  console.log(`  Portal: ${PORTAL_ADDRESS}`)
  console.log(`  Token: ${L1_TOKEN_ADDRESS}`)
  console.log(`  Sandbox: ${IS_SANDBOX}`)

  // Set up refund system
  let refundScheduler: RefundScheduler | undefined
  if (L2_BRIDGE_ADDRESS && L2_TOKEN_ADDRESS) {
    const { AztecAddress: AztecAddr } = await import("@aztec/aztec.js/addresses")
    const l2Refunder = new L2Refunder(
      backend,
      adminAccount,
      contractService,
      {
        tokenAddress: AztecAddr.fromString(L2_TOKEN_ADDRESS),
        bridgeAddress: AztecAddr.fromString(L2_BRIDGE_ADDRESS),
      },
      sponsoredFeePaymentMethod,
    )
    refundScheduler = new RefundScheduler(l2Refunder, bridgeService)
    console.log("  Refund scheduler: enabled")
  } else {
    console.log("  Refund scheduler: disabled (L2_BRIDGE_ADDRESS or L2_TOKEN_ADDRESS not set)")
  }

  const app = createApp(bridgeService, undefined, undefined, refundScheduler)

  app.listen(PORT, () => {
    console.log(`\nServer listening on http://localhost:${PORT}`)
    console.log("\nEndpoints:")
    console.log(`  GET  /health               - Health check`)
    console.log(`  POST /setup                - Register deposit EOA`)
    console.log(`  GET  /balance/:eoaAddress  - Check balance`)
    console.log(`  POST /sweep                - Queue sweep+claim job (EIP-7702)`)
    console.log(`  POST /sweep-stealth        - Queue stealth CREATE2 sweep+claim job`)
    console.log(`  GET  /sweep/:jobId         - Poll sweep job`)
    console.log(`  POST /withdraw             - Queue L2→L1 withdrawal job`)
    console.log(`  GET  /withdraw/:jobId      - Poll withdrawal job`)
    console.log(`  GET  /paylinks             - List tracked paylinks`)
    console.log(`  GET  /paylinks/:address    - Get paylink details`)
    console.log(`  POST /paylinks/:address/refund - Manual refund trigger`)
    console.log(`  POST /twitter/request_token    - Twitter OAuth request token`)
    console.log(`  POST /twitter/access_token     - Twitter OAuth access token`)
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
