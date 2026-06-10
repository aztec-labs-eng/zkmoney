/**
 * ENS CCIP-Read Gateway Server
 *
 * Resolves ENS wildcard queries (e.g. alice.zk.money) to fresh stealth
 * deposit addresses via EIP-3668 CCIP-Read.
 *
 * Endpoints:
 *   GET  /health                - Health check
 *   GET  /ccip/:sender/:data    - CCIP-Read resolution (returns signed stealth address)
 *   POST /register              - Register username → stealth key + L2 address
 *
 * Background:
 *   TransferListener subscribes to the bridge token's Transfer events and
 *   dispatches the bridge-relayer's /sweep when a tracked address is funded.
 *   SweepPoller runs reconcile-only, recovering sweeps the relayer dropped.
 */

import express from "express"
import type { Express } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { pathToFileURL } from "url"

import { loadSecretsIntoEnv, type SecretsEnvironment } from "../src/secrets/index.js"
import { loadConfig, type GatewayConfig } from "./src/utils/config.js"
import { StealthAddressService } from "./src/services/StealthAddressService.js"
import { SigningService } from "./src/services/SigningService.js"
import { TransferListener } from "./src/services/TransferListener.js"
import { DeployListener } from "./src/services/DeployListener.js"
import { SweepPoller } from "./src/services/SweepPoller.js"
import { createResolveRouter } from "./src/routes/resolve.js"
import { createDepositStatusRouter } from "./src/routes/depositStatus.js"
import { createPendingSweepsRouter } from "./src/routes/pendingSweeps.js"
import { createDepositAddressRouter } from "./src/routes/depositAddress.js"
import { createRegisterAddressRouter } from "./src/routes/registerAddress.js"
import { PgUserStore } from "./src/stores/PgUserStore.js"
import type { IUserStore } from "./src/stores/IUserStore.js"
import { PgStealthAddressStore } from "./src/stores/PgStealthAddressStore.js"
import { PgEventCursorStore } from "./src/stores/PgEventCursorStore.js"
import { AppAttestVerifier } from "./src/services/AppAttestVerifier.js"
import { PgAppAttestStore } from "./src/stores/PgAppAttestStore.js"
import { createRegisterTagRouter } from "./src/routes/registerTag.js"
import { createLookupTagRouter } from "./src/routes/lookupTag.js"
import { createResolveL2Router } from "./src/routes/resolveL2.js"
import { createResolveOwnerRouter } from "./src/routes/resolveOwner.js"
import { createResolveXmtpRouter } from "./src/routes/resolveXmtp.js"
import { createUpdateTagRouter } from "./src/routes/updateTag.js"
import { createAttestKeyRouter } from "./src/routes/attestKey.js"
import { createPool } from "./src/db/pool.js"
import { resolverLimiter, registerLimiter } from "./src/middleware/rateLimiting.js"

dotenv.config({ path: [".env", "../.env"] })

export async function createApp(config: GatewayConfig): Promise<{
  app: Express
  userStore: IUserStore
  stealthStore: PgStealthAddressStore
  stealthService: StealthAddressService | null
  signingService: SigningService | null
  transferListener: TransferListener | null
  deployListener: DeployListener | null
  sweepPoller: SweepPoller | null
  shutdown: () => Promise<void>
}> {
  const app: Express = express()
  // Trust exactly one proxy hop (CloudFront) so express-rate-limit reads the
  // real client IP from X-Forwarded-For instead of the CF edge address. Value
  // of 1 (not `true`) prevents downstream callers from spoofing the header.
  app.set("trust proxy", 1)

  app.use(
    cors({
      credentials: true,
      origin: true,
      methods: ["GET", "POST", "PUT", "OPTIONS"],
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

  // Initialize user store + app attest
  const pool = createPool()
  const userStore: IUserStore = new PgUserStore(pool)
  const stealthStore = new PgStealthAddressStore(pool)
  const appAttestStore = new PgAppAttestStore(pool)
  const appAttestVerifier = new AppAttestVerifier(config.IS_TEST_MODE, appAttestStore, {
    rootCaPem: config.APP_ATTEST_ROOT_CA_PEM,
    appId: config.APP_ATTEST_APP_ID,
  })

  app.use("/attest-key", createAttestKeyRouter(appAttestVerifier, appAttestStore, config))

  // L2 tag routes (always mounted). Rate limits match the retiring
  // xmtp-registry's baseline; disabled under IS_TEST_MODE so local tests
  // don't get throttled.
  app.use(
    "/register-tag",
    registerLimiter(config.IS_TEST_MODE),
    createRegisterTagRouter(userStore, appAttestVerifier, appAttestStore, config),
  )
  app.use("/lookup", createLookupTagRouter(userStore))
  app.use(
    "/resolve-l2",
    resolverLimiter(config.IS_TEST_MODE),
    createResolveL2Router(userStore),
  )
  app.use(
    "/update-tag",
    registerLimiter(config.IS_TEST_MODE),
    createUpdateTagRouter(userStore, appAttestVerifier, appAttestStore, config),
  )
  app.use(
    "/resolve-owner",
    resolverLimiter(config.IS_TEST_MODE),
    createResolveOwnerRouter(userStore),
  )
  app.use(
    "/resolve-xmtp",
    resolverLimiter(config.IS_TEST_MODE),
    createResolveXmtpRouter(userStore),
  )

  // L1 stealth / CCIP infrastructure (skipped in TAG_RESOLVER_ONLY mode)
  let stealthService: StealthAddressService | null = null
  let signingService: SigningService | null = null
  let transferListener: TransferListener | null = null
  let deployListener: DeployListener | null = null
  let sweepPoller: SweepPoller | null = null

  if (!config.TAG_RESOLVER_ONLY) {
    stealthService = new StealthAddressService(config, stealthStore)
    signingService = await SigningService.create(config)

    // CCIP-Read resolution endpoint
    app.use("/ccip", createResolveRouter(stealthService, signingService, config, userStore))

    // Mobile-friendly stealth deposit address generator (alternative to CCIP-Read)
    app.use(
      "/deposit-address",
      createDepositAddressRouter(userStore, stealthService, config.rollupId),
    )

    // Client-derived odd-nonce stealth address registration. Per-IP rate limited
    // (registerLimiter). CORS intentionally omitted (native caller).
    // NOTE: there is no per-tag cap on outstanding unswept rows yet — a bounded
    // pending-row cap per tag (emitting TOO_MANY_PENDING) is a follow-up.
    app.use(
      "/register-address",
      registerLimiter(config.IS_TEST_MODE),
      createRegisterAddressRouter(userStore, stealthService, stealthStore, config),
    )

    app.use("/deposit-status", createDepositStatusRouter(config, stealthStore))

    // Public unswept-address feed for the (future) autonomous sweeper fleet —
    // public sweep params only, see decentralized-relayer.md §6/§9.1. Additive:
    // changes no existing behaviour today.
    app.use("/pending-sweeps", createPendingSweepsRouter(config, stealthStore))

    // Background sweep work (detection + reconcile) is split out to its own
    // ECS worker in non-dev tiers (see iac/modules/ecs-worker + poller.ts).
    // Set SWEEP_POLLER_ENABLED=false in the HTTP service's env to skip
    // construction here when the worker is live.
    if (config.SWEEP_POLLER_ENABLED) {
      // Event-driven funding detection (replaces SweepPoller's balanceOf poll).
      const cursorStore = new PgEventCursorStore(pool)
      transferListener = new TransferListener(config, stealthStore, cursorStore)
      transferListener.start().catch((err) => {
        console.error("[Gateway] TransferListener failed to start:", err)
      })

      // Chain-as-done-bus: mark rows swept from the on-chain StealthDepositDeployed
      // event, regardless of which relayer swept. Keeps /pending-sweeps unswept-only
      // once the eager single-relayer path is retired. Always on.
      deployListener = new DeployListener(config, stealthStore, cursorStore)
      deployListener.start().catch((err) => {
        console.error("[Gateway] DeployListener failed to start:", err)
      })

      // SweepPoller reconciles the EAGER path (polls the single relayer's job
      // status, re-dispatches drops/failures). Only meaningful while eager
      // dispatch is on; once the fleet is live (GATEWAY_EAGER_SWEEP_ENABLED=false)
      // DeployListener is the sole swept-marker and there are no eager jobs to poll.
      if (config.GATEWAY_EAGER_SWEEP_ENABLED !== false) {
        sweepPoller = new SweepPoller(config, stealthStore)
        sweepPoller.start()
      }
    }
  }

  // Health check
  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      mode: config.TAG_RESOLVER_ONLY ? "tag-resolver-only" : "full",
      ...(signingService ? { signer: signingService.signerAddress } : {}),
    })
  })

  const shutdown = async () => {
    transferListener?.stop()
    deployListener?.stop()
    sweepPoller?.stop()
    await pool.end()
  }

  return {
    app,
    userStore,
    stealthStore,
    stealthService,
    signingService,
    transferListener,
    deployListener,
    sweepPoller,
    shutdown,
  }
}

async function main() {
  console.log("=".repeat(60))
  console.log("ENS CCIP-Read Gateway")
  console.log("=".repeat(60))

  // Pull runtime secrets (GATEWAY_SIGNER_PRIVATE_KEY, L1_RPC_URL, etc.) from
  // AWS Secrets Manager into process.env before loadConfig() reads them. No-op
  // when OBSIDION_SECRETS_SOURCE is unset / "env" (local dev path).
  if (process.env.OBSIDION_TIER) {
    await loadSecretsIntoEnv({
      environment: process.env.OBSIDION_TIER as SecretsEnvironment,
      service: "ens-gateway",
    })
  }

  const config = await loadConfig()

  const { app, signingService, shutdown } = await createApp(config)

  app.listen(config.port, () => {
    console.log(`\nServer listening on http://localhost:${config.port}`)
    console.log(`  Mode: ${config.TAG_RESOLVER_ONLY ? "tag-resolver-only" : "full"}`)

    if (!config.TAG_RESOLVER_ONLY) {
      console.log(`  Signer: ${signingService!.signerAddress}`)
      console.log(`  Resolver: ${config.resolverAddress}`)
      console.log(`  Factory: ${config.factoryAddress}`)
      console.log(`  Portal: ${config.portalAddress}`)
      console.log(`  Token: ${config.tokenAddress}`)
      console.log(`  Relayer: ${config.relayerUrl}`)
      console.log(`  Response TTL: ${config.responseTtl}s`)
      console.log(
        `  Detection: Transfer events (${config.l1WsUrl ? `ws ${config.l1WsUrl}` : "http poll-fallback"})`,
      )
      console.log(`  Reconcile interval: ${config.sweepReconcileInterval}ms`)
    }

    console.log("\nEndpoints:")
    console.log(`  GET  /health              - Health check`)
    console.log(`  POST /attest-key          - App Attest key attestation`)
    console.log(`  POST /register-tag        - L2 tag registration`)
    console.log(`  GET  /lookup/:tag         - Tag availability lookup`)
    console.log(`  GET  /resolve-l2/:tag     - Resolve tag to L2 address`)
    console.log(`  PUT  /update-tag          - Rename tag`)
    if (!config.TAG_RESOLVER_ONLY) {
      console.log(`  GET  /ccip/:sender/:data   - CCIP-Read resolution`)
      console.log(`  POST /register            - User registration (L1 stealth)`)
    }
    console.log("\nPress Ctrl+C to stop\n")
  })

  // Graceful shutdown
  process.on("SIGINT", async () => {
    await shutdown()
    process.exit(0)
  })
  process.on("SIGTERM", async () => {
    await shutdown()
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
