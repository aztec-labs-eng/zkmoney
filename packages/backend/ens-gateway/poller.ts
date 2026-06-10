/**
 * Sweep worker entry — runs the Transfer-event detection (TransferListener)
 * and the reconcile loop (SweepPoller), no Express.
 *
 * Deployed as its own ECS worker (iac/modules/ecs-worker), sharing the same
 * Docker image as the HTTP gateway but with this file as the CMD entry. The
 * HTTP gateway runs with SWEEP_POLLER_ENABLED=false so only one process
 * advances the cursor and dispatches sweeps.
 *
 * Singleton today (desired_count = 1). C.11 advisory-lock leader election is
 * the eventual upgrade for HA — both this worker and the bridge-relayer.
 */

import dotenv from "dotenv"
import { pathToFileURL } from "url"

import { loadSecretsIntoEnv, type SecretsEnvironment } from "../src/secrets/index.js"
import { loadConfig } from "./src/utils/config.js"
import { SweepPoller } from "./src/services/SweepPoller.js"
import { TransferListener } from "./src/services/TransferListener.js"
import { DeployListener } from "./src/services/DeployListener.js"
import { PgStealthAddressStore } from "./src/stores/PgStealthAddressStore.js"
import { PgEventCursorStore } from "./src/stores/PgEventCursorStore.js"
import { createPool } from "./src/db/pool.js"

dotenv.config({ path: [".env", "../.env"] })

async function main() {
  console.log("=".repeat(60))
  console.log("ENS Gateway — SweepPoller worker")
  console.log("=".repeat(60))

  // Pull runtime secrets (DATABASE_URL, L1_RPC_URL, GATEWAY_SIGNER_KMS_KEY_ARN,
  // etc.) from AWS into process.env before loadConfig() reads them. Same shape
  // as app.ts — both share the "ens-gateway" SSM bundle.
  if (process.env.OBSIDION_TIER) {
    await loadSecretsIntoEnv({
      environment: process.env.OBSIDION_TIER as SecretsEnvironment,
      service: "ens-gateway",
    })
  }

  const config = await loadConfig()

  if (config.TAG_RESOLVER_ONLY) {
    console.error("TAG_RESOLVER_ONLY is set — SweepPoller has no work to do. Exiting.")
    process.exit(0)
  }

  const pool = createPool()
  const stealthStore = new PgStealthAddressStore(pool)
  const cursorStore = new PgEventCursorStore(pool)
  const transferListener = new TransferListener(config, stealthStore, cursorStore)
  const deployListener = new DeployListener(config, stealthStore, cursorStore)
  // SweepPoller reconciles the eager single-relayer path; skip it once the
  // decentralized fleet is live (GATEWAY_EAGER_SWEEP_ENABLED=false) — DeployListener
  // is then the sole swept-marker. See app.ts for the same gate.
  const poller =
    config.GATEWAY_EAGER_SWEEP_ENABLED !== false ? new SweepPoller(config, stealthStore) : null

  console.log(`  Token:    ${config.tokenAddress}`)
  console.log(`  Relayer:  ${config.relayerUrl}`)
  console.log(
    `  Detection: Transfer events (${config.l1WsUrl ? `ws ${config.l1WsUrl}` : "http poll-fallback"})`,
  )
  console.log(`  Reconcile: ${config.sweepReconcileInterval}ms`)
  console.log(`  Stale-after: ${config.sweepStaleAfterMs}ms`)
  console.log("")

  transferListener.start().catch((err) => {
    console.error("TransferListener failed to start:", err)
  })
  deployListener.start().catch((err) => {
    console.error("DeployListener failed to start:", err)
  })
  poller?.start()

  const shutdown = async () => {
    console.log("\nShutting down…")
    transferListener.stop()
    deployListener.stop()
    poller?.stop()
    await pool.end()
    process.exit(0)
  }

  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("SweepPoller worker failed to start:", err)
    process.exit(1)
  })
}
