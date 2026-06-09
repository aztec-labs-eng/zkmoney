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
import { SweepPoller } from "./src/services/SweepPoller.js"
import { createResolveRouter } from "./src/routes/resolve.js"
import { createDepositStatusRouter } from "./src/routes/depositStatus.js"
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
import { assertTestModeAllowed } from "./src/utils/testModeGuard.js"
import { Network } from "@obsidion/core/constants"

dotenv.config({ path: [".env", "../.env"] })

export function createApp(config: GatewayConfig): {
  app: Express
  userStore: IUserStore
  stealthStore: PgStealthAddressStore
  stealthService: StealthAddressService | null
  signingService: SigningService | null
  transferListener: TransferListener | null
  sweepPoller: SweepPoller | null
  shutdown: () => Promise<void>
} {
  // R-SEC5: fail fast if the signature-bypass test mode is set on a networked
  // tier. Must run before any route is mounted.
  assertTestModeAllowed(config.IS_TEST_MODE, process.env.NETWORK ?? Network.SANDBOX)

  const app: Express = express()

  // Behind one CloudFront hop in deployed tiers — trust the first proxy so
  // express-rate-limit keys on the real client IP (X-Forwarded-For), not the
  // edge IP. Assumes the origin is only reachable via CloudFront.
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
  let sweepPoller: SweepPoller | null = null

  if (!config.TAG_RESOLVER_ONLY) {
    stealthService = new StealthAddressService(config, stealthStore)
    signingService = new SigningService(config)

    // CCIP-Read resolution endpoint
    app.use("/ccip", createResolveRouter(stealthService, signingService, config, userStore))

    // Stealth deposit address generator — signed responses for the zk.money web
    // page + the mobile client. Per-IP rate limited (resolverLimiter); the route
    // adds a per-tag pending-row cap. NOTE: CORS stays the permissive global
    // origin:true for v1 (public read endpoint); a per-route allowlist can't
    // restrict it behind the global cors and a clean restriction needs a
    // global-cors refactor — deferred hardening.
    app.use(
      "/deposit-address",
      resolverLimiter(config.IS_TEST_MODE),
      createDepositAddressRouter(userStore, stealthService, stealthStore, signingService, config),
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

      // SweepPoller now runs reconcile-only: it recovers sweeps the relayer
      // dropped or failed.
      sweepPoller = new SweepPoller(config, stealthStore)
      sweepPoller.start()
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

  // R-SEC5 (defense in depth): createApp() rejects IS_TEST_MODE on a known
  // non-sandbox NETWORK, but an UNSET NETWORK falls back to sandbox — which would
  // let the signature bypass boot silently on a misconfigured tier. At the real
  // server entrypoint, require NETWORK to be set explicitly whenever test mode is
  // on, so a deploy that forgets it fails fast instead of running unauthenticated.
  if (config.IS_TEST_MODE && !process.env.NETWORK) {
    throw new Error(
      "[security] IS_TEST_MODE is enabled but NETWORK is unset. Set NETWORK explicitly " +
        "(NETWORK=sandbox for local dev) — refusing to boot the signature bypass on an " +
        "unspecified network.",
    )
  }

  const { app, signingService, shutdown } = createApp(config)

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
