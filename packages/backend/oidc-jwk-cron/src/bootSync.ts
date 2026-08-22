// Boots the JWK sync stack — wallet, PXE, contract registry, PasswordFPC — and hands back the
// closure that performs one sync. Shared by the long-lived dev cron and the deployed Lambda.

import { Network } from "@obsidion/core/constants"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "../../src/secrets/index.js"
import { retryWithBackoff } from "../../src/retry.js"
import { assertFpcPassword } from "../../src/secrets/assertFpcPassword.js"
import { AZTEC_NODE_URL, NETWORK } from "./utils/constants.js"
import { logger } from "./utils/logger.js"

export type JwkSyncResult = { synced: Record<string, number>; skipped: string[] }

export interface BootOptions {
  /** Absolute PXE store path. Lambda must pass one under /tmp; the rest of its filesystem is read-only. */
  dataDirectory?: string
  /** LMDB map size. Unset means the kv-store default of 10GB, which overruns a Lambda's /tmp. */
  dataStoreMapSizeKb?: number
}

/** Null when the network has no sync work — sandbox seeds the registry through deploy.ts instead. */
export async function bootJwkSync(
  opts: BootOptions = {},
): Promise<(() => Promise<JwkSyncResult>) | null> {
  logger.log(`Network: ${NETWORK}`)
  logger.log(`AZTEC_NODE_URL: ${AZTEC_NODE_URL}`)

  if (NETWORK === Network.SANDBOX) {
    logger.log("NETWORK=sandbox — JWK sync has no work.")
    return null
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
  if (!adminSecretKey) throw new Error("ADMIN_SECRET_KEY is required for the JWK cron")

  // Heavy Aztec deps loaded lazily so the process boots fast in environments
  // (CI, local dev) that may shim @aztec/* differently.
  const { ObsidionWalletBackend } = await import("@obsidion/sdk/backend")
  const { OidcKeyRegistryServer } = await import("./services/OidcKeyRegistryServer.js")
  const { JWKSyncService } = await import("./services/JWKSyncService.js")
  const { SyncStateStore } = await import("./services/SyncStateStore.js")
  const {
    ContractService,
    NodeContractServiceStorage,
    CONTRACT_SERVICE_VERSION,
    PasswordFPCPaymentMethod,
    createNode,
  } = await import("@obsidion/sdk")
  const { Fr } = await import("@aztec/aztec.js/fields")
  const { getDeployAdminAccount } = await import("../../src/adminAccount.js")
  const { Gas, GasSettings } = await import("@aztec/stdlib/gas")
  const { BlockNumber } = await import("@aztec/foundation/branded-types")

  // Read here, not from the @obsidion/core constant: that one snapshots process.env at module
  // load, which is before loadSecretsIntoEnv above puts the AWS bundle there.
  const node = createNode(AZTEC_NODE_URL, process.env.AZTEC_NODE_API_KEY)
  const proverEnabled = NETWORK !== Network.SANDBOX
  // ObsidionWalletBackend.create + getDeployAdminAccount + node.getBlock all hit
  // the Aztec node — retry the whole boot sequence so a transient node
  // outage at startup doesn't crashloop. One run is bounded, so a 10x
  // exponential-backoff retry totalling up to ~5 min still leaves room
  // inside the caller's window.
  const { wallet, adminAccount, networkId } = await retryWithBackoff(
    async () => {
      const w = await ObsidionWalletBackend.create(node, {
        proverEnabled,
        ...(opts.dataDirectory ? { dataDirectory: opts.dataDirectory } : {}),
        ...(opts.dataStoreMapSizeKb ? { dataStoreMapSizeKb: opts.dataStoreMapSizeKb } : {}),
      })
      const acc = await getDeployAdminAccount(w, Fr.fromString(adminSecretKey))
      const blockHash = (await w.node.getBlock(BlockNumber(1)))?.hash
      const id = blockHash ? BigInt(blockHash.toString()).toString() : ""
      return { wallet: w, adminAccount: acc, networkId: id }
    },
    {
      description: "ObsidionWalletBackend.create + getDeployAdminAccount",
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
    },
    // Tier registry URL. Without it ContractService falls back to the
    // @obsidion/core constants default and silently syncs JWKs into the
    // WRONG tier's OidcKeyRegistry contract.
    process.env.ADDRESS_REGISTRY_URL,
  )

  await contractService.fetchAddressesForRegistry()

  // Fail closed: the JWK cron pays L2 fees via the PasswordFPC — never the drainable SponsorFPC.
  // resolvePasswordFpc statically imports @obsidion/sdk, so lazy-import it here (after the other
  // lazy imports) to keep it off the boot path. It validates the secret, discovers + registers the
  // PasswordFPC, and throws on any failure.
  const { resolvePasswordFpc } = await import("../../src/fpc/resolvePasswordFpc.js")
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
  return async () => {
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
}
