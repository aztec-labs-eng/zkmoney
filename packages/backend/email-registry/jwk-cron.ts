/**
 * JWK Sync Cron — extracted from app.ts per dossier B.4.
 *
 * Runs as its own ECS task (iac/modules/ecs-worker), sharing the email-registry
 * Docker image but with this file as the CMD entry. Holds ADMIN_SECRET_KEY;
 * the HTTP service does not.
 *
 * No express. Boots, runs an initial sync, then re-syncs every hour. Singleton
 * (desired_count = 1) — Postgres dedupe via the registry's idempotency would
 * make multiple replicas safe, but the txs are network-bound (Aztec) and there's
 * no win to running more than one.
 */

import cron from "node-cron"
import { Network } from "@obsidion/core/constants"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "../src/secrets/index.js"
import { AZTEC_NODE_URL, NETWORK } from "./src/utils/constants.js"
import { logger } from "./src/utils/logger.js"
import dotenv from "dotenv"
dotenv.config()
dotenv.config({ path: "../.env" })

async function runOnce(syncFn: () => Promise<{ added: unknown[]; removed: unknown[] }>) {
  try {
    const result = await syncFn()
    logger.log("JWK sync complete:", {
      added: result.added.length,
      removed: result.removed.length,
    })
  } catch (err) {
    logger.error("JWK sync failed:", err)
  }
}

async function main() {
  logger.log("=".repeat(60))
  logger.log("Email Registry — JWK sync cron")
  logger.log("=".repeat(60))
  logger.log(`Network: ${NETWORK}`)
  logger.log(`AZTEC_NODE_URL: ${AZTEC_NODE_URL}`)

  if (NETWORK === Network.SANDBOX) {
    logger.log("NETWORK=sandbox — JWK sync has no work. Exiting.")
    process.exit(0)
  }

  // Pull ADMIN_SECRET_KEY from AWS Secrets Manager when running as a deployed
  // worker. No-op when ZK_MONEY_SECRETS_SOURCE is unset / "env" (local dev).
  if (process.env.ZK_MONEY_TIER) {
    await loadSecretsIntoEnv({
      environment: process.env.ZK_MONEY_TIER as SecretsEnvironment,
      service: "email-registry-jwk",
    })
  }

  const adminSecretKey = process.env.ADMIN_SECRET_KEY
  if (!adminSecretKey) {
    logger.error("ADMIN_SECRET_KEY is required for the JWK cron — refusing to start")
    process.exit(1)
  }

  // Heavy Aztec deps loaded lazily so the process boots fast in environments
  // (CI, local dev) that may shim @aztec/* differently.
  const { createAztecNodeClient } = await import("@aztec/aztec.js/node")
  const { ObsidionWalletBackend } = await import("@obsidion/sdk/backend")
  const { EmailRegistryServer } = await import("./src/services/EmailRegistryServer.js")
  const { JWKSyncService } = await import("./src/services/JWKSyncService.js")
  const {
    ContractService,
    NodeContractServiceStorage,
    CONTRACT_SERVICE_VERSION,
  } = await import("@obsidion/sdk")
  const { Fr } = await import("@aztec/aztec.js/fields")
  const { BlockNumber } = await import("@aztec/foundation/branded-types")

  const node = createAztecNodeClient(AZTEC_NODE_URL)
  const proverEnabled = NETWORK !== Network.SANDBOX
  const wallet = await ObsidionWalletBackend.create(node, { proverEnabled })

  const adminAccount = await wallet.getAdminAccount(Fr.fromString(adminSecretKey), Fr.ONE)

  const blockHash = await (await wallet.node.getBlock(BlockNumber(1)))?.hash()
  const networkId = blockHash ? BigInt(blockHash.toString()).toString() : ""

  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, NETWORK as Network)
  const contractService = ContractService.getInstance(
    storage,
    wallet.node,
    wallet.pxe,
    NETWORK as Network,
    {
      useHardcodedArtifact: true,
      useLocalArtifactForToken: true,
    },
  )

  await contractService.fetchAddressesForRegistry()
  const sponsorFpcAddr = await contractService.getContractAddress("sponsorFPC")
  if (sponsorFpcAddr) {
    wallet.setOwnSponsorFPCAddress(sponsorFpcAddr)
    logger.log(`  SponsorFPC: ${sponsorFpcAddr.toString()}`)
  } else {
    logger.error("sponsorFPC address not found — JWK sync will fail")
  }

  const emailRegistryServer = new EmailRegistryServer(
    wallet,
    adminAccount,
    networkId,
    contractService,
  )

  const jwkSyncService = new JWKSyncService(emailRegistryServer)
  const sync = () => jwkSyncService.syncJwkKeys()

  logger.log("Running initial JWK sync...")
  await runOnce(sync)

  cron.schedule("0 * * * *", async () => {
    logger.log("Running scheduled JWK sync...")
    await runOnce(sync)
  })
  logger.log("JWK sync cron scheduled (every hour)")

  const shutdown = () => {
    logger.log("Shutting down JWK cron")
    process.exit(0)
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}

main().catch((err) => {
  logger.error("JWK cron failed to start:", err)
  process.exit(1)
})
