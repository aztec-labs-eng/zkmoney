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
 *   SweepPoller checks all generated addresses for ERC20 balances and triggers
 *   the bridge-relayer's /sweep-stealth when funded.
 */

import { createHash } from "node:crypto"
import express from "express"
import type { Express, Request, Response } from "express"
import cors from "cors"
import dotenv from "dotenv"
import { pathToFileURL } from "url"

import { loadConfig, type GatewayConfig } from "./src/utils/config.js"
import { StealthAddressService } from "./src/services/StealthAddressService.js"
import { SigningService } from "./src/services/SigningService.js"
import { SweepPoller } from "./src/services/SweepPoller.js"
import { createResolveRouter } from "./src/routes/resolve.js"
import { createRegisterRouter } from "./src/routes/register.js"
import { PgUserStore } from "./src/stores/PgUserStore.js"
import type { IUserStore } from "./src/stores/IUserStore.js"
import { AppAttestVerifier } from "./src/services/AppAttestVerifier.js"
import { PgAppAttestStore } from "./src/stores/PgAppAttestStore.js"
import { createRegisterTagRouter } from "./src/routes/registerTag.js"
import { createLookupTagRouter } from "./src/routes/lookupTag.js"
import { createResolveL2Router } from "./src/routes/resolveL2.js"
import { createUpdateTagRouter } from "./src/routes/updateTag.js"
import { createPool } from "./src/db/pool.js"

dotenv.config()

export function createApp(config: GatewayConfig): {
  app: Express
  userStore: IUserStore
  stealthService: StealthAddressService | null
  signingService: SigningService | null
  sweepPoller: SweepPoller | null
  shutdown: () => Promise<void>
} {
  const app: Express = express()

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
  const appAttestStore = new PgAppAttestStore(pool)
  const appAttestVerifier = new AppAttestVerifier(config.IS_TEST_MODE, appAttestStore, {
    rootCaPem: config.APP_ATTEST_ROOT_CA_PEM,
    appId: config.APP_ATTEST_APP_ID,
  })

  // ── App Attest key attestation ──────────────────────────────────────────────
  app.post("/attest-key", async (req: Request, res: Response) => {
    try {
      const { keyId, attestation, l2Address } = req.body as Partial<{
        keyId: string
        attestation: string
        l2Address: string
      }>

      if (!keyId || !attestation || !l2Address) {
        res.status(400).json({ error: "Missing required fields: keyId, attestation, l2Address" })
        return
      }

      // Look up user by L2 address — user must be registered before attesting a device key
      const owner = await userStore.getByOwner(l2Address)
      if (!owner) {
        res.status(404).json({ error: "User not found for this l2Address — register first" })
        return
      }

      const clientDataHash = createHash("sha256").update(l2Address, "utf-8").digest("hex")

      if (config.IS_TEST_MODE) {
        await appAttestStore.register(keyId, "04" + "00".repeat(64), owner.userId)
        console.log(
          "[attest-key] Test key registered for l2Address:",
          l2Address,
          "keyId:",
          keyId,
        )
        res.status(201).json({ keyId })
        return
      }

      const result = await appAttestVerifier.verifyAttestation(attestation, clientDataHash, keyId)
      if (!result) {
        res.status(401).json({ error: "Attestation verification failed" })
        return
      }

      await appAttestStore.register(keyId, result.publicKey, owner.userId)
      console.log("[attest-key] Key registered for l2Address:", l2Address, "keyId:", keyId)
      res.status(201).json({ keyId })
    } catch (err) {
      console.error("[POST /attest-key] error:", err)
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // L2 tag routes (always mounted)
  app.use(
    "/register-tag",
    createRegisterTagRouter(userStore, appAttestVerifier, appAttestStore, config),
  )
  app.use("/lookup", createLookupTagRouter(userStore))
  app.use("/resolve-l2", createResolveL2Router(userStore))
  app.use(
    "/update-tag",
    createUpdateTagRouter(userStore, appAttestVerifier, appAttestStore, config),
  )
  app.get("/resolve-owner/:address", async (req, res) => {
    const record = await userStore.getByOwner(req.params.address)
    if (!record) {
      res.json({ tag: null })
      return
    }
    res.json({ tag: record.tag })
  })

  // L1 stealth / CCIP infrastructure (skipped in TAG_RESOLVER_ONLY mode)
  let stealthService: StealthAddressService | null = null
  let signingService: SigningService | null = null
  let sweepPoller: SweepPoller | null = null

  if (!config.TAG_RESOLVER_ONLY) {
    stealthService = new StealthAddressService(config)
    signingService = new SigningService(config)
    sweepPoller = new SweepPoller(config)

    // CCIP-Read resolution endpoint
    app.use("/ccip", createResolveRouter(stealthService, signingService, config, userStore))

    // User registration (L1 stealth)
    app.use("/register", createRegisterRouter(userStore))

    // Simple deposit address endpoint (mobile-friendly alternative to CCIP-Read)
    const rollupId = config.l1ChainId.toString()
    app.get("/deposit-address/:tag", async (req: Request, res: Response) => {
      try {
        const tag = typeof req.params.tag === "string" ? req.params.tag : req.params.tag[0]
        console.log(`[deposit-address] Looking up tag: "${tag}"`)
        const resolution = await userStore.resolveTag(tag, rollupId)
        console.log(
          `[deposit-address] User found:`,
          resolution
            ? {
                l2Address: resolution.l2Address,
                hasSpendingKey: !!resolution.spendingPublicKey,
                hasViewingKey: !!resolution.viewingKeyNodeXpriv,
              }
            : "NOT FOUND",
        )
        if (!resolution?.spendingPublicKey || !resolution?.viewingKeyNodeXpriv) {
          console.log(
            `[deposit-address] User "${tag}" missing stealth keys — not registered via POST /register`,
          )
          res.status(404).json({ error: "User not registered for L1 deposits" })
          return
        }
        const stealth = stealthService!.generate(
          resolution.spendingPublicKey as `0x${string}`,
          resolution.l2Address as `0x${string}`,
          tag,
          resolution.viewingKeyNodeXpriv,
        )
        res.json({ depositAddress: stealth.depositAddress })
      } catch (err) {
        console.error("[GET /deposit-address/:tag] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    })

    sweepPoller.start()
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
    sweepPoller?.stop()
    await pool.end()
  }

  return { app, userStore, stealthService, signingService, sweepPoller, shutdown }
}

async function main() {
  console.log("=".repeat(60))
  console.log("ENS CCIP-Read Gateway")
  console.log("=".repeat(60))

  const config = loadConfig()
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
      console.log(`  Sweep poll interval: ${config.sweepPollInterval}ms`)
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
