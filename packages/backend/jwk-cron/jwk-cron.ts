// JWK Sync Cron — separate process so this entry holds ADMIN_SECRET_KEY and the HTTP service doesn't.
// Singleton; initial sync at boot then hourly. Network-bound (Aztec) — no win to multi-replica.

import cron from "node-cron"
import { Network } from "@obsidion/core/constants"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "../src/secrets/index.js"
import { retryWithBackoff } from "../src/retry.js"
import { assertFpcPassword } from "../src/secrets/assertFpcPassword.js"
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
    return true
  } catch (err) {
    logger.error("JWK sync failed:", err)
    return false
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

  // Pull ADMIN_SECRET_KEY + DATABASE_URL from SSM when running as a deployed
  // worker. No-op when OBSIDION_SECRETS_SOURCE is unset / "env" (local dev).
  if (process.env.OBSIDION_TIER) {
    // "email-registry", not "jwk-cron": the SSM path is deliberately unrenamed.
    // The parameter name is the resource identity, so changing it is a
    // destroy/create — and rds-bootstrap.sh only writes DATABASE_URL when it
    // CREATES the role, so the value could not be re-seeded. Rename it with the
    // move to create_parameters = false, not before.
    await loadSecretsIntoEnv({
      environment: process.env.OBSIDION_TIER as SecretsEnvironment,
      service: "email-registry",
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
  const { OidcKeyRegistryServer } = await import("./src/services/OidcKeyRegistryServer.js")
  const { JWKSyncService } = await import("./src/services/JWKSyncService.js")
  const {
    ContractService,
    NodeContractServiceStorage,
    CONTRACT_SERVICE_VERSION,
    PasswordFPCPaymentMethod,
  } = await import("@obsidion/sdk")
  const { Fr } = await import("@aztec/aztec.js/fields")
  const { Gas, GasSettings } = await import("@aztec/stdlib/gas")
  const { BlockNumber } = await import("@aztec/foundation/branded-types")

  const node = createAztecNodeClient(AZTEC_NODE_URL)
  const proverEnabled = NETWORK !== Network.SANDBOX
  // ObsidionWalletBackend.create + getAdminAccount + node.getBlock all hit
  // the Aztec node — retry the whole boot sequence so a transient node
  // outage at task startup doesn't crashloop. The cron is one-shot in
  // staging (ONE_SHOT=true), so a 10x exponential-backoff retry that
  // totals up to ~5 min still completes inside EventBridge's window.
  const { wallet, adminAccount, networkId } = await retryWithBackoff(
    async () => {
      const w = await ObsidionWalletBackend.create(node, { proverEnabled })
      const acc = await w.getAdminAccount(Fr.fromString(adminSecretKey), Fr.ONE)
      const blockHash = (await w.node.getBlock(BlockNumber(1)))?.hash
      const id = blockHash ? BigInt(blockHash.toString()).toString() : ""
      return { wallet: w, adminAccount: acc, networkId: id }
    },
    {
      description: "ObsidionWalletBackend.create + getAdminAccount",
      onRetry: (err, attempt, nextDelayMs) => {
        const msg = err instanceof Error ? err.message : String(err)
        logger.warn(
          `Aztec node boot attempt ${attempt} failed (${msg}) — retrying in ${nextDelayMs}ms`,
        )
      },
    },
  )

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
    // Tier registry URL. Without it ContractService falls back to the
    // @obsidion/core constants default and silently syncs JWKs into the
    // WRONG tier's EmailRegistry contract.
    process.env.ADDRESS_REGISTRY_URL,
  )

  await contractService.fetchAddressesForRegistry()

  // Fail closed: the JWK cron pays L2 fees via the PasswordFPC — never the drainable SponsorFPC.
  // resolvePasswordFpc statically imports @obsidion/sdk, so lazy-import it here (after the other
  // lazy imports) to keep it off the boot path. It validates the secret, discovers + registers the
  // PasswordFPC, and throws on any failure → caught by main().catch → process.exit(1).
  const { resolvePasswordFpc } = await import("../src/fpc/resolvePasswordFpc.js")
  const fpcPassword = assertFpcPassword()
  const { address: passwordFpcAddress } = await resolvePasswordFpc(
    { contractService, node: wallet.node, pxe: wallet.pxe },
    fpcPassword,
  )
  logger.log(`  PasswordFPC: ${passwordFpcAddress.toString()}`)

  const emailRegistryServer = new OidcKeyRegistryServer(
    wallet,
    adminAccount,
    networkId,
    contractService,
  )

  const jwkSyncService = new JWKSyncService(emailRegistryServer)
  // Build the fee override per run so the PasswordFPC's embedded max_fee tracks current fees.
  // The override carries `from` explicitly — getSendOptions returns it verbatim (no default merge).
  const sync = async () => {
    const gasSettings = GasSettings.fallback({
      maxFeesPerGas: await wallet.node.getCurrentMinFees(),
      gasLimits: Gas.from((await wallet.node.getNodeInfo()).txsLimits.gas),
    })
    const sendOptions = {
      from: adminAccount.getAddress(),
      fee: {
        paymentMethod: new PasswordFPCPaymentMethod(fpcPassword, passwordFpcAddress, gasSettings),
        gasSettings,
      },
    }
    return jwkSyncService.syncJwkKeys(sendOptions)
  }

  logger.log("Running initial JWK sync...")
  const ok = await runOnce(sync)

  // ONE_SHOT contract (iac/modules/eventbridge-cron-task): EventBridge
  // Scheduler fires a fresh task every hour, so the process must exit after
  // a single sync — otherwise each fire leaves a resident task behind and
  // they pile up. Long-lived node-cron mode remains for docker-compose dev.
  if (process.env.ONE_SHOT === "true") {
    logger.log(`ONE_SHOT=true — exiting after single sync (${ok ? "success" : "failure"})`)
    process.exit(ok ? 0 : 1)
  }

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
