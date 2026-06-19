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
 *   GET  /tee-signer/status   - Sandbox-only local TEE signer metadata
 *   POST /tee-signer/rpc      - Sandbox-only local TEE signer RPC
 *
 * Environment Variables:
 *   RELAYER_PRIVATE_KEY - Relayer L1 private key (required)
 *   DATABASE_URL        - Postgres connection string (required, or PG* fallback vars)
 *   L1_RPC_URL          - L1 RPC URL (default: http://localhost:8545)
 *   AZTEC_NODE_URL      - Aztec node URL (default: http://localhost:8080)
 *   L1_CHAIN_ID         - L1 chain ID as bigint string (default: 31337)
 *   PORT                - Server port (default: 3457)
 *   IS_SANDBOX          - "true" for sandbox mode, "false" for testnet (default: true)
 *   OXIDE_ENV_REGISTRY_URL / OXIDE_VERSION - optional manifest profile override
 *                         (both or neither); addresses + enclave URL resolve from
 *                         the manifest/registry, never from per-address env vars
 *
 * When OBSIDION_TIER is set, runtime keys are loaded from
 * `obsidion/<tier>/bridge-relayer/runtime` before process.env reads.
 */

import express from "express"
import type { Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { pathToFileURL } from "url"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { createLogger } from "@aztec/foundation/log"
import { foundry, sepolia } from "viem/chains"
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
import { createTeeSignerRouter } from "./src/routes/teeSigner.js"
import { recoverIncompleteJobs } from "./src/recoverIncompleteJobs.js"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "../src/secrets/index.js"
import { retryWithBackoff } from "../src/retry.js"
import { assertFpcPassword } from "../src/secrets/assertFpcPassword.js"
import { classifyTupleChange, resolveOxideProfileOverride } from "./src/tee/manifestRoll.js"
import { assertTeeSignerApproved } from "./src/tee/index.js"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  Network,
} from "@obsidion/sdk"
import {
  AZTEC_NODE_URL as CORE_AZTEC_NODE_URL,
  L1_CHAIN_ID as CORE_L1_CHAIN_ID,
  L1_RPC_URL as CORE_L1_RPC_URL,
  SERVICE_PORTS,
} from "@obsidion/core/constants"

dotenv.config({ path: [".env", "../.env"] })

// ── Configuration ─────────────────────────────────────────────────────────────

interface RelayerConfig {
  port: number
  network: Network
  isSandbox: boolean
  relayerPrivateKey: Hex | undefined
  l1EoaKmsKeyArn: string | undefined
  l1RpcUrl: string
  aztecNodeUrl: string
  l1ChainId: bigint
  adminSecretKey: string
  relayerSecretKey: string | undefined
  logScanChunkBlocks: number | undefined
  logScanLookbackBlocks: number | undefined
  addressRegistryUrl: string | undefined
}

// Reads happen on call, not module load, so secrets-loader can populate env first.
function loadConfig(): RelayerConfig {
  const network = (process.env.NETWORK ?? Network.SANDBOX) as Network
  const isSandbox = network === Network.SANDBOX
  return {
    port: process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.bridgeRelayer,
    network,
    isSandbox,
    relayerPrivateKey: (process.env.RELAYER_PRIVATE_KEY ??
      (isSandbox
        ? process.env.RELAYER_PRIVATE_KEY_SANDBOX
        : process.env.RELAYER_PRIVATE_KEY_TESTNET)) as Hex | undefined,
    l1EoaKmsKeyArn: process.env.L1_EOA_KMS_KEY_ARN,
    l1RpcUrl:
      process.env.L1_RPC_URL ??
      (isSandbox ? process.env.L1_RPC_URL_SANDBOX : process.env.L1_RPC_URL_TESTNET) ??
      CORE_L1_RPC_URL.LOCAL,
    aztecNodeUrl: process.env.AZTEC_NODE_URL ?? CORE_AZTEC_NODE_URL,
    l1ChainId: process.env.L1_CHAIN_ID
      ? BigInt(process.env.L1_CHAIN_ID)
      : BigInt(CORE_L1_CHAIN_ID.LOCAL),
    adminSecretKey: process.env.ADMIN_SECRET_KEY as string,
    relayerSecretKey: process.env.RELAYER_SECRET_KEY,
    logScanChunkBlocks: process.env.LOG_SCAN_CHUNK_BLOCKS
      ? parseInt(process.env.LOG_SCAN_CHUNK_BLOCKS, 10)
      : undefined,
    logScanLookbackBlocks: process.env.LOG_SCAN_LOOKBACK_BLOCKS
      ? parseInt(process.env.LOG_SCAN_LOOKBACK_BLOCKS, 10)
      : undefined,
    addressRegistryUrl: process.env.ADDRESS_REGISTRY_URL,
  }
}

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
  options: { exposeSandboxTeeSigner?: boolean } = {},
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

  // ── Routes ─────────────────────────────────────────────────────────────────

  app.use(createHealthRouter({ bridgeService }))
  app.use("/sweep", createSweepRouter({ store, bridgeService, sweepQueue, feePaymentMethod }))
  app.use("/withdraw", createWithdrawRouter({ store, bridgeService, withdrawQueue }))
  if (options.exposeSandboxTeeSigner) {
    app.use("/tee-signer", createTeeSignerRouter({ bridgeService }))
  }

  return app
}

// ── Startup ───────────────────────────────────────────────────────────────────

async function main() {
  const logger = createLogger("RelayerApp")

  logger.info("=".repeat(60))
  logger.info("Bridge Relayer Server")
  logger.info("=".repeat(60))

  // Populate env from AWS SSM before loadConfig reads it (no-op when OBSIDION_TIER unset).
  if (process.env.OBSIDION_TIER) {
    await loadSecretsIntoEnv({
      environment: process.env.OBSIDION_TIER as SecretsEnvironment,
      service: "bridge-relayer",
    })
  }

  const config = loadConfig()

  if (!config.adminSecretKey) throw new Error("ADMIN_SECRET_KEY env var is required")

  // L1 signing source check — staging uses KMS, dev uses raw key. Exactly
  // one must be set when L1 signing is required (i.e. not pure sandbox).
  if (!config.isSandbox && !config.relayerPrivateKey && !config.l1EoaKmsKeyArn) {
    throw new Error(
      "On non-sandbox tiers, one of RELAYER_PRIVATE_KEY or L1_EOA_KMS_KEY_ARN is required",
    )
  }

  // Fail closed before doing any work / listening: on testnet+ the relayer pays L2 claim fees
  // via the PasswordFPC and must have a valid FPC_PASSWORD. Sandbox uses the free default sponsor.
  const fpcPassword = config.network !== Network.SANDBOX ? assertFpcPassword() : undefined

  // ── HTTP server: bind /health first so ECS sees the task as alive ────────
  const app: Express = express()
  app.set("trust proxy", 1)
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
  // Shallow liveness — process is up. Independent of whether the Aztec
  // node + DB + L1 connection have finished initializing.
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "bridge-relayer" })
  })
  // Readiness — true once heavy init has completed. ECS uses /health;
  // external monitoring + automated rollouts watch /ready.
  let ready = false
  app.get("/ready", (_req, res) => {
    if (ready) res.json({ status: "ready" })
    else res.status(503).json({ status: "initializing" })
  })
  const server = app.listen(config.port, () => {
    logger.info(`HTTP server listening on http://localhost:${config.port} (initializing…)`)
  })

  // ── L1/L2 addresses from ContractService (address registry) ───────────────

  // Manifest profile selection is a deployment concern: env-pair override
  // (OXIDE_ENV_REGISTRY_URL + OXIDE_VERSION, both-or-neither) beats the
  // OXIDE_ENV_PROFILES core constant, so relayer cutovers (dev.json →
  // staging.json) don't require a core rebuild. Throws on a half-set pair.
  const oxideProfileOverride = resolveOxideProfileOverride()

  const csStorage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, config.network)
  const cs = ContractService.getInstance(
    csStorage,
    undefined,
    undefined,
    config.network,
    {
      useHardcodedArtifact: false,
      useLocalArtifactForToken: false,
      ...(oxideProfileOverride ? { oxideEnvProfile: oxideProfileOverride } : {}),
    },
    config.addressRegistryUrl,
  )
  const l1 = await retryWithBackoff(() => cs.getL1Addresses(), {
    description: "ContractService.getL1Addresses",
    onRetry: (err, attempt, nextDelayMs) => {
      const msg = err instanceof Error ? err.message : String(err)
      logger.warn(
        `getL1Addresses attempt ${attempt} failed (${msg}) — retrying in ${nextDelayMs}ms`,
      )
    },
  })
  logger.info(`L1 addresses loaded from ContractService (${config.network})`)

  const PORTAL_ADDRESS = l1.portal as Address
  const L1_TOKEN_ADDRESS = l1.token as Address
  const FACTORY_ADDRESS = (l1.factory || undefined) as Address | undefined

  // L2 addresses from ContractService (stored in versioned section of registry)
  await cs.fetchAddressesForRegistry()
  const l2BridgeAddr = await cs.getContractAddress("assertedToken")
  // Token and bridge are the same consolidated assertedToken contract.
  const l2TokenAddr = await cs.getContractAddress("assertedToken")
  const sponsoredFpcAddr = await cs.getContractAddress("sponsorFPC")
  // One tuple per boot (R3): every oxide-owned value above was read through
  // this instance's overlay; capture the SAME tuple so the signer wiring in
  // createRelayerBackend uses a matching {enclaveUrl, portal} pair (the new
  // instance there asserts against this snapshot). resetInstance() disposes
  // this instance's manifest client — the frozen snapshot survives.
  const oxideTupleSnapshot = cs.getOxideClient()?.getCurrentTuple() ?? undefined
  ContractService.resetInstance()

  const L2_BRIDGE_ADDRESS = l2BridgeAddr ?? undefined
  const L2_TOKEN_ADDRESS = l2TokenAddr ?? undefined
  logger.info(
    `L2 bridge: ${L2_BRIDGE_ADDRESS ?? "not set"}, L2 token: ${L2_TOKEN_ADDRESS ?? "not set"}`,
  )

  // ── Database setup ─────────────────────────────────────────────────────────

  const pool = createPool()
  logger.info("Running database migrations...")
  await migrate(pool)
  logger.info("Migrations complete")

  const store = new PgRelayerStore(pool)

  // ── BridgeService setup ────────────────────────────────────────────────────

  const {
    bridgeService,
    sponsoredFeePaymentMethod,
    contractService: relayerContractService,
    reconnectRemoteTeeSigner,
  } = await retryWithBackoff(
    () =>
      createRelayerBackend(
        {
          aztecNodeUrl: config.aztecNodeUrl,
          relayerPrivateKey: config.relayerPrivateKey,
          l1EoaKmsKeyArn: config.l1EoaKmsKeyArn,
          l1RpcUrl: config.l1RpcUrl,
          l1ChainId: config.l1ChainId,
          l1Chain: config.l1ChainId === BigInt(CORE_L1_CHAIN_ID.SEPOLIA) ? sepolia : foundry,
          portalAddress: PORTAL_ADDRESS,
          tokenAddress: L1_TOKEN_ADDRESS,
          l2BridgeAddress: L2_BRIDGE_ADDRESS,
          l2TokenAddress: L2_TOKEN_ADDRESS,
          l2TimeoutSeconds: 2400,
          network: config.network,
          factoryAddress: FACTORY_ADDRESS,
          adminSecretKey: config.adminSecretKey,
          relayerSecretKey: config.relayerSecretKey,
          sponsoredFpcAddress: sponsoredFpcAddr?.toString(),
          fpcPassword,
          logScanChunkBlocks: config.logScanChunkBlocks,
          logScanLookbackBlocks: config.logScanLookbackBlocks,
          addressRegistryUrl: config.addressRegistryUrl,
          ...(oxideProfileOverride ? { oxideEnvProfile: oxideProfileOverride } : {}),
          oxideTupleSnapshot,
        },
        store,
      ),
    {
      description: "createRelayerBackend",
      onRetry: (err, attempt, nextDelayMs) => {
        const msg = err instanceof Error ? err.message : String(err)
        logger.warn(
          `createRelayerBackend attempt ${attempt} failed (${msg}) — retrying in ${nextDelayMs}ms`,
        )
      },
    },
  )

  const relayerAddress = bridgeService.getRelayerAddress()
  logger.info("BridgeService initialized", {
    portalAddress: PORTAL_ADDRESS,
    tokenAddress: L1_TOKEN_ADDRESS,
    network: config.network,
    relayer: relayerAddress,
    registry: config.addressRegistryUrl ?? "(default)",
  })

  if (config.network === Network.SANDBOX && L2_BRIDGE_ADDRESS) {
    await assertTeeSignerApproved({
      node: createAztecNodeClient(config.aztecNodeUrl),
      l2BridgeAddress: L2_BRIDGE_ADDRESS,
      signer: bridgeService.getTeeSigner(),
      logger,
    })
  }

  // ── Queue setup ────────────────────────────────────────────────────────────

  // Default 1 (shared EOA). Clamped [1, 20] to prevent RPC quota exhaustion.
  // Warn if > 1 (in-process nonce allocator not yet implemented).
  const sweepConcurrency = Math.max(
    1,
    Math.min(20, parseInt(process.env.SWEEP_CONCURRENCY ?? "1", 10) || 1),
  )
  if (sweepConcurrency !== 1) {
    logger.warn(
      `SWEEP_CONCURRENCY=${sweepConcurrency} — parallel sweeps require an in-process L1 nonce allocator that is not yet implemented; you may hit mempool collisions until that lands. Keep this at 1 unless you know what you're doing.`,
    )
  }
  // Failure-triggered manifest refresh (R6): every TEE failure surfaces as a
  // job failure, so this one seam covers claim AND withdraw paths. refresh()
  // is single-flight and a no-op when the tuple is unchanged; if it applies a
  // new tuple, the roll watcher below classifies and reacts.
  const oxideClient = relayerContractService.getOxideClient()
  const onJobFailure = () => {
    void oxideClient?.refresh()
  }
  const sweepQueue = new JobQueue(sweepConcurrency, store, { onJobFailure })
  const withdrawQueue = new JobQueue(50, store, { onJobFailure })

  await recoverIncompleteJobs(
    store,
    sweepQueue,
    withdrawQueue,
    bridgeService,
    sponsoredFeePaymentMethod,
    logger,
  )

  // ── Oxide manifest roll watcher (remote TEE only) ──────────────────────────
  // BridgeService's L1 wiring and the remote signer's bridgeContext are baked
  // at boot. When a NEWER applied tuple (the client's monotonic guard already
  // discarded stale CloudFront edges) differs from the boot tuple:
  //   - enclave-only roll → reconnect the remote signer in place
  //   - portal/l2Token roll → environment redeployed: drain queues
  //     (queued rows become terminal `failed` in the store so recovery can't
  //     resume them against the new env), finish the running job, exit(1)
  //     for the supervisor to restart against the fresh tuple.
  const SHUTDOWN_TIMEOUT_MS = 30_000
  let draining = false
  const isDraining = () => draining

  if (oxideClient && oxideTupleSnapshot && process.env.TEE_BACKEND?.trim() === "remote") {
    const bootTuple = oxideTupleSnapshot
    const drainAndExit = async (tuple: OxideEnvTuple): Promise<void> => {
      draining = true
      logger.error(
        `oxide environment redeployed (portal ${bootTuple.portal} → ${tuple.portal}, ` +
          `l2Token ${bootTuple.l2Token} → ${tuple.l2Token}, gitSha ${tuple.gitSha}, ` +
          `ts ${tuple.timestamp}) — draining and exiting for supervisor restart`,
      )
      const reason =
        "environment redeployed (oxide manifest roll) — job dropped; retry against the new environment"
      await sweepQueue.drain(reason)
      await withdrawQueue.drain(reason)
      const deadline = Date.now() + SHUTDOWN_TIMEOUT_MS
      while (
        (sweepQueue.runningCount > 0 || withdrawQueue.runningCount > 0) &&
        Date.now() < deadline
      ) {
        await new Promise<void>((resolve) => setTimeout(resolve, 200))
      }
      server.close()
      await store.close()
      process.exit(1)
    }

    oxideClient.subscribe((tuple) => {
      if (draining) return
      const change = classifyTupleChange(bootTuple, tuple)
      if (change === "redeploy") {
        void drainAndExit(tuple)
      } else if (change === "reconnect" && reconnectRemoteTeeSigner) {
        logger.warn(`enclave rolled (${bootTuple.enclaveUrl} → ${tuple.enclaveUrl}) — reconnecting`)
        void reconnectRemoteTeeSigner(tuple.enclaveUrl).catch((err) =>
          logger.error("remote TEE signer reconnect failed", err),
        )
      }
    })

    // Interval re-check: a roll while the OLD enclave still answers would
    // otherwise go undetected until a failure. 10 min default; the exact
    // cadence is not load-bearing (failure + interval both funnel into the
    // same single-flight refresh).
    const ROLL_CHECK_INTERVAL_MS = 10 * 60_000
    const rollTimer = setInterval(() => void oxideClient.refresh(), ROLL_CHECK_INTERVAL_MS)
    rollTimer.unref?.()
  }

  // ── Mount full route surface (HTTP server already listening above) ────────
  app.use(createHealthRouter({ bridgeService }))
  app.use(
    "/sweep",
    createSweepRouter({
      store,
      bridgeService,
      sweepQueue,
      feePaymentMethod: sponsoredFeePaymentMethod,
      isDraining,
    }),
  )
  app.use("/withdraw", createWithdrawRouter({ store, bridgeService, withdrawQueue, isDraining }))
  if (config.network === Network.SANDBOX) {
    app.use("/tee-signer", createTeeSignerRouter({ bridgeService }))
  }

  ready = true
  logger.info("Relayer ready — full route surface live")
  logger.info("Endpoints:")
  logger.info("  GET  /health               - Liveness (always on)")
  logger.info("  GET  /ready                - Readiness (true post-init)")
  logger.info("  GET  /balance/:eoaAddress  - Check balance")
  logger.info("  POST /sweep                - Queue stealth CREATE2 sweep+claim job")
  logger.info("  GET  /sweep/:jobId         - Poll sweep job")
  logger.info("  POST /withdraw             - Queue L2→L1 withdrawal job")
  logger.info("  GET  /withdraw/:jobId      - Poll withdrawal job")
  if (config.network === Network.SANDBOX) {
    logger.info("  GET  /tee-signer/status    - Sandbox TEE signer metadata")
    logger.info("  POST /tee-signer/rpc       - Sandbox TEE signer RPC")
  }

  // ── Graceful shutdown ──────────────────────────────────────────────────────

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
