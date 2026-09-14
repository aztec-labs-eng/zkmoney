// JWK sync cron — keeps the on-chain OidcKeyRegistry stocked with the providers' current JWKS.
// Singleton; initial sync at boot then hourly. Network-bound (Aztec) — no win to multi-replica.

import cron from "node-cron"
import { Network } from "@obsidion/core/constants"
import {
  fingerprintUrl,
  safeErrorDetail,
  structuredLogRecord,
} from "@obsidion/service-runtime/logging"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "@obsidion/service-runtime/secrets"
import { retryWithBackoff } from "@obsidion/service-runtime/retry"
import { assertFpcPassword } from "@obsidion/service-runtime/secrets/assertFpcPassword"
import { NETWORK } from "./src/utils/constants.js"
import { profileBootEnv, resolveProfileBoot } from "./src/profileBoot.js"
import { logger } from "./src/utils/logger.js"
import dotenv from "dotenv"
dotenv.config()
dotenv.config({ path: "../.env" })

async function runOnce(
  syncFn: () => Promise<{ synced: Record<string, number>; skipped: string[] }>,
) {
  try {
    const result = await syncFn()
    logger.log(
      JSON.stringify(
        structuredLogRecord({
          level: "info",
          service: "oidc-jwk-cron",
          environment: process.env.OBSIDION_TIER,
          event: "scheduled_job.completed",
          job: "jwk-sync",
          outcome: "succeeded",
          synced_count: Object.keys(result.synced).length,
          skipped_count: result.skipped.length,
        }),
      ),
    )
    return true
  } catch (err) {
    logger.error(
      JSON.stringify(
        structuredLogRecord({
          level: "error",
          service: "oidc-jwk-cron",
          environment: process.env.OBSIDION_TIER,
          event: "scheduled_job.completed",
          job: "jwk-sync",
          outcome: "failed",
          error: safeErrorDetail(err),
        }),
      ),
    )
    return false
  }
}

async function main() {
  logger.log("=".repeat(60))
  logger.log("OidcKeyRegistry — JWK sync cron")
  logger.log("=".repeat(60))
  logger.log(`Network: ${NETWORK}`)

  if (NETWORK === Network.SANDBOX) {
    logger.log("NETWORK=sandbox — JWK sync has no work. Exiting.")
    process.exit(0)
  }

  // Pull ADMIN_SECRET_KEY from AWS SSM when running as a deployed worker.
  // No-op when OBSIDION_SECRETS_SOURCE is unset / "env" (local dev).
  if (process.env.OBSIDION_TIER) {
    await loadSecretsIntoEnv({
      environment: process.env.OBSIDION_TIER as SecretsEnvironment,
      service: "oidc-jwk-cron",
    })
  }

  const adminSecretKey = process.env.ADMIN_SECRET_KEY
  if (!adminSecretKey) {
    logger.error("ADMIN_SECRET_KEY is required for the JWK cron — refusing to start")
    process.exit(1)
  }

  // Node URL and every contract address come from one profile document, so the cron cannot end up
  // syncing a tier's JWKs into another tier's registry. A typed failure here crashes the boot: the
  // retry loop below wraps sync runs, not config.
  const { nodeUrl, snapshot } = await resolveProfileBoot(profileBootEnv(process.env, NETWORK))
  logger.log(`Node: ${fingerprintUrl(nodeUrl)}`)

  // Heavy Aztec deps loaded lazily so the process boots fast in environments
  // (CI, local dev) that may shim @aztec/* differently.
  const { getDeployAdminAccount, ObsidionWalletBackend } = await import("@obsidion/sdk/backend")
  const { OidcKeyRegistryServer } = await import("./src/services/OidcKeyRegistryServer.js")
  const { JWKSyncService } = await import("./src/services/JWKSyncService.js")
  const { SyncStateStore } = await import("./src/services/SyncStateStore.js")
  const {
    ContractService,
    NodeContractServiceStorage,
    PasswordFPCPaymentMethod,
    createNode,
  } = await import("@obsidion/sdk")
  const { Fr } = await import("@aztec/aztec.js/fields")
  const { Gas, GasSettings } = await import("@aztec/stdlib/gas")
  const { BlockNumber } = await import("@aztec/foundation/branded-types")

  // Key read here, not from the @obsidion/core constant: that one snapshots process.env at module
  // load, which is before loadSecretsIntoEnv above puts the AWS bundle there.
  const node = createNode(nodeUrl, process.env.AZTEC_NODE_API_KEY)
  const proverEnabled = NETWORK !== Network.SANDBOX
  // ObsidionWalletBackend.create + getDeployAdminAccount + node.getBlock all hit
  // the Aztec node — retry the whole boot sequence so a transient node
  // outage at task startup doesn't crashloop. The cron is one-shot in
  // staging (ONE_SHOT=true), so a 10x exponential-backoff retry that
  // totals up to ~5 min still completes inside EventBridge's window.
  const { wallet, adminAccount, networkId } = await retryWithBackoff(
    async () => {
      const w = await ObsidionWalletBackend.create(node, { proverEnabled })
      const acc = await getDeployAdminAccount(w, Fr.fromString(adminSecretKey))
      const blockHash = (await w.node.getBlock(BlockNumber(1)))?.hash
      const id = blockHash ? BigInt(blockHash.toString()).toString() : ""
      return { wallet: w, adminAccount: acc, networkId: id }
    },
    {
      description: "ObsidionWalletBackend.create + getDeployAdminAccount",
      onRetry: (err, attempt, nextDelayMs) => {
        logger.warn(
          JSON.stringify(
            structuredLogRecord({
              level: "warn",
              service: "oidc-jwk-cron",
              environment: process.env.OBSIDION_TIER,
              event: "dependency.retry",
              dependency: "aztec-node",
              attempt,
              next_delay_ms: nextDelayMs,
              error: safeErrorDetail(err),
            }),
          ),
        )
      },
    },
  )

  const storage = new NodeContractServiceStorage(NETWORK as Network)
  const contractService = ContractService.getInstance(
    storage,
    wallet.node,
    wallet.pxe,
    NETWORK as Network,
    { source: "profile", config: snapshot },
  )

  // Fail closed: the JWK cron pays L2 fees via the PasswordFPC — never the drainable SponsorFPC.
  // Keep PasswordFPC resolution off the boot path until the wallet and contract service exist. It
  // validates the secret, discovers + registers the
  // PasswordFPC, and throws on any failure → caught by main().catch → process.exit(1).
  const { resolvePasswordFpc } = await import("./src/fpc/resolvePasswordFpc.js")
  const fpcPassword = assertFpcPassword()
  const { address: passwordFpcAddress } = await resolvePasswordFpc(
    { contractService, node: wallet.node, pxe: wallet.pxe },
    fpcPassword,
  )
  logger.log(`  PasswordFPC: ${passwordFpcAddress.toString()}`)

  const registryServer = new OidcKeyRegistryServer(wallet, adminAccount, networkId, contractService)

  const stateStore = SyncStateStore.fromEnv()
  logger.log(
    stateStore
      ? `Change gate on: state in SSM parameter ${process.env.JWKS_STATE_PARAM}`
      : "Change gate off (JWKS_STATE_PARAM unset) — every run writes on-chain",
  )
  const jwkSyncService = new JWKSyncService(registryServer, stateStore)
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
  logger.error(
    JSON.stringify(
      structuredLogRecord({
        level: "error",
        service: "oidc-jwk-cron",
        environment: process.env.OBSIDION_TIER,
        event: "service.boot.failed",
        error: safeErrorDetail(err),
      }),
    ),
  )
  process.exit(1)
})
