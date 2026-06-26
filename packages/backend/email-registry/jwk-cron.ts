// JWK Sync Cron — separate process so this entry holds ADMIN_SECRET_KEY and the HTTP service doesn't.
// Singleton; initial sync at boot then hourly. Network-bound (Aztec) — no win to multi-replica.

import cron from "node-cron"
import { randomUUID } from "node:crypto"
import { SSMClient, GetParameterCommand } from "@aws-sdk/client-ssm"
import { Network } from "@obsidion/core/constants"
import {
  loadSecretsIntoEnv,
  commonPathPrefix,
  type SecretsEnvironment,
} from "../src/secrets/index.js"
import { retryWithBackoff } from "../src/retry.js"
import { assertFpcPassword } from "../src/secrets/assertFpcPassword.js"
import { AZTEC_NODE_URL, NETWORK } from "./src/utils/constants.js"
import { logger } from "./src/utils/logger.js"
import * as commitLock from "./src/stores/commitLock.js"
import type { JwkSyncResult } from "./src/services/JWKSyncService.js"
import dotenv from "dotenv"
dotenv.config()
dotenv.config({ path: "../.env" })

// DynamoDB row/lock key (NETWORK_KEY env), identical on the probe + commit task.
// Distinct from the block-hash networkId, which keys only the Postgres mirror.
const NETWORK_KEY = process.env.NETWORK_KEY ?? NETWORK

// Set once the lock is acquired; cleared on release. Lets main().catch release a held
// lock when boot throws after acquire (otherwise it lingers until its DynamoDB TTL).
let lockOwner: string | null = null

// Structured metric log lines (mirrors the probe's OIDC_PROBE_METRIC). No
// CloudWatch SDK dep — the IaC metric-filters (Unit 7) match these tokens.
// Shape: `OIDC_COMMIT_METRIC {json}`. The token prefix means the line is NOT
// pure JSON, so the metric filters match on quoted substrings of the compact
// (no-space) JSON, not `$.field` selectors.
// Metric names:
//  - operator.key_age_days : age of the ADMIN_SECRET_KEY SSM param (alarm > 90)
//  - commit.ok             : a sync pass succeeded
//  - commit.failed         : a sync pass failed (alarm on count >= 1)
const METRIC_TOKEN = "OIDC_COMMIT_METRIC"

function emitMetric(metric: string, fields: Record<string, unknown> = {}): void {
  const json = JSON.stringify({ metric, networkKey: NETWORK_KEY, ...fields })
  // Append the numeric value as a trailing space-delimited token so the metric-filter can extract the gauge.
  const trailing = typeof fields.value === "number" ? ` ${fields.value}` : ""
  logger.log(`${METRIC_TOKEN} ${json}${trailing}`)
}

// Emit operator-key-age (days since the ADMIN_SECRET_KEY SSM param's LastModifiedDate) — metadata only, never key
// material. AWS-only; the daily safety-net run fires it once a day.
async function emitOperatorKeyAge() {
  if (process.env.OBSIDION_SECRETS_SOURCE !== "aws") return

  const tier = process.env.OBSIDION_TIER as SecretsEnvironment | undefined
  if (!tier) return

  // Same path the secrets loader builds: ADMIN_SECRET_KEY lives in `common`.
  const name = `${commonPathPrefix(tier)}ADMIN_SECRET_KEY`
  try {
    const client = new SSMClient({ region: process.env.AWS_REGION ?? "us-east-1" })
    const res = await client.send(new GetParameterCommand({ Name: name }))
    const lastModified = res.Parameter?.LastModifiedDate
    if (!lastModified) {
      logger.warn("operator-key-age: SSM param has no LastModifiedDate — skipping metric")
      return
    }
    const ageDays = Math.floor((Date.now() - lastModified.getTime()) / 86_400_000)
    emitMetric("operator.key_age_days", { value: ageDays })
  } catch (err) {
    logger.warn("operator-key-age: failed to read SSM param metadata —", err)
  }
}

// Lock TTL must exceed Fargate boot + PXE init + a full commit; the renew
// heartbeat keeps a long run alive (commitLock.ts contract).
const LOCK_TTL_SECONDS = Number(process.env.JWK_COMMIT_LOCK_TTL_SECONDS ?? 900)
const LOCK_RENEW_INTERVAL_MS = Math.floor((LOCK_TTL_SECONDS * 1000) / 3)

async function runOnce(syncFn: () => Promise<JwkSyncResult>) {
  try {
    const result = await syncFn()
    logger.log("JWK sync complete:", {
      added: result.added.length,
      removed: result.removed.length,
      alerts: result.alerts,
    })
    if (result.alerts.length > 0) {
      logger.error("JWK sync raised alerts:", result.alerts)
    }
    emitMetric("commit.ok", { added: result.added.length, removed: result.removed.length })
    return true
  } catch (err) {
    logger.error("JWK sync failed:", err)
    emitMetric("commit.failed", { error: err instanceof Error ? err.message : String(err) })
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

  // NETWORK_KEY keys the DynamoDB rows + lock and MUST match the probe's value
  // (the probe throws if unset). Fail closed in any non-sandbox run so a
  // misconfigured tier can't silently key by a different value than the probe.
  if (!process.env.NETWORK_KEY) {
    logger.error(
      "NETWORK_KEY is required for the JWK cron (must match the probe) — refusing to start",
    )
    process.exit(1)
  }

  // Pull ADMIN_SECRET_KEY from AWS Secrets Manager when running as a deployed
  // worker. No-op when OBSIDION_SECRETS_SOURCE is unset / "env" (local dev).
  if (process.env.OBSIDION_TIER) {
    // Load the email-registry bundle (not a separate jwk one): the cron
    // shares the EmailRegistry Postgres DB with the HTTP service, so it
    // needs the same DATABASE_URL. Without it, db/index.ts falls back to
    // localhost:5433 and the JWK read fails with ECONNREFUSED.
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

  // Concurrency guard: acquire the per-network DynamoDB lock before booting the SDK. The loser of a race exits
  // cleanly (0) — a held lock is not a failure.
  const ownerId = randomUUID()
  const acquired = await commitLock.acquire(NETWORK_KEY, ownerId, LOCK_TTL_SECONDS)
  if (acquired.isErr()) {
    logger.error(`Commit lock store unreachable (${acquired.error.message}) — refusing to start`)
    process.exit(1)
  }
  if (!acquired.value) {
    logger.log(`Commit lock held for ${NETWORK_KEY} — another committer is running. Exiting.`)
    process.exit(0)
  }
  logger.log(`Commit lock acquired for ${NETWORK_KEY} (owner ${ownerId})`)
  lockOwner = ownerId

  // Renew heartbeat so a long commit (Fargate boot + PXE init + tx) isn't
  // reclaimed mid-flight. Stopped + lock released by releaseLock() before exit.
  const renewTimer = setInterval(() => {
    void commitLock.renew(NETWORK_KEY, ownerId, LOCK_TTL_SECONDS).then((res) => {
      if (res.isErr()) logger.error("Commit lock renew errored:", res.error)
      else if (!res.value) logger.warn("Commit lock lost during run (reclaimed by another owner)")
    })
  }, LOCK_RENEW_INTERVAL_MS)

  const releaseLock = async () => {
    clearInterval(renewTimer)
    const released = await commitLock.release(NETWORK_KEY, ownerId)
    if (released.isErr()) logger.error("Commit lock release errored:", released.error)
    lockOwner = null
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
  const { GasSettings } = await import("@aztec/stdlib/gas")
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
      const blockHash = await (await w.node.getBlock(BlockNumber(1)))?.hash()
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

  // Fail closed: the cron pays L2 fees via the PasswordFPC, never the drainable SponsorFPC. resolvePasswordFpc
  // statically imports @obsidion/sdk, so lazy-import it here to keep it off the boot path; it throws on any failure.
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

  // Read the same remove-safe knobs the probe uses (REMOVAL_MIN_PROBES / REMOVAL_MIN_ELAPSED_MS),
  // so tuning them keeps probe-trigger and committer-removal timing in lockstep.
  const jwkSyncService = new JWKSyncService(emailRegistryServer, NETWORK_KEY, {
    absenceThreshold: Number(process.env.REMOVAL_MIN_PROBES ?? 3),
    minElapsedMs: Number(process.env.REMOVAL_MIN_ELAPSED_MS ?? 900_000),
  })
  // Build the fee override per run so the PasswordFPC's embedded max_fee tracks current fees.
  // The override carries `from` explicitly — getSendOptions returns it verbatim (no default merge).
  const sync = async () => {
    const gasSettings = GasSettings.fallback({
      maxFeesPerGas: await wallet.node.getCurrentMinFees(),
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
  await emitOperatorKeyAge()
  const ok = await runOnce(sync)

  // ONE_SHOT contract (iac/modules/eventbridge-cron-task): EventBridge
  // Scheduler fires a fresh task every hour, so the process must exit after
  // a single sync — otherwise each fire leaves a resident task behind and
  // they pile up. Long-lived node-cron mode remains for docker-compose dev.
  if (process.env.ONE_SHOT === "true") {
    logger.log(`ONE_SHOT=true — exiting after single sync (${ok ? "success" : "failure"})`)
    await releaseLock()
    process.exit(ok ? 0 : 1)
  }

  cron.schedule("0 * * * *", async () => {
    logger.log("Running scheduled JWK sync...")
    await emitOperatorKeyAge()
    await runOnce(sync)
  })
  logger.log("JWK sync cron scheduled (every hour)")

  const shutdown = async () => {
    logger.log("Shutting down JWK cron")
    await releaseLock()
    process.exit(0)
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}

main().catch(async (err) => {
  logger.error("JWK cron failed to start:", err)
  if (lockOwner) {
    const released = await commitLock.release(NETWORK_KEY, lockOwner)
    if (released.isErr()) logger.error("Commit lock release errored on failure:", released.error)
  }
  process.exit(1)
})
