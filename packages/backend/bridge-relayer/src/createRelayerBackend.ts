/**
 * Reusable helper to bootstrap the relayer's PXE, admin account,
 * ContractService singleton and BridgeService instance.
 *
 * Used by:
 *   - app.ts (production server startup)
 *   - e2e tests that need a real BridgeService without copy-pasting setup code
 */

import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
// getInitialTestAccountsData removed — admin key is now always required
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { createPublicClient, http, type Chain, type Hex, type LocalAccount } from "viem"
import type { AztecNode } from "@aztec/stdlib/interfaces/client"
import { createLogger, type Logger } from "@aztec/foundation/log"

import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { BridgeService, type BridgeServiceConfig } from "./BridgeService.js"
import {
  LocalTEESignerClient,
  RemoteTEESignerClient,
  type ITEESigner,
} from "./tee/index.js"
import type { PortalContext as BridgeContext } from "@oxide/oxide-lib/types.js"
import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"
import { EthAddress } from "@aztec/foundation/eth-address"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  DEFAULT_CONTRACTS,
  Network,
} from "@obsidion/sdk"
import { FPCDeployer } from "../../fees/src/FPCDeployer.js"
import { createKmsAccount } from "./utils/kmsAccount.js"
import type { Address } from "viem/accounts"
import type { IRelayerStore } from "./db/IRelayerStore.js"
import { resolvePasswordFpc, type PasswordFpcSource } from "../../src/fpc/resolvePasswordFpc.js"

// TODO: Make a version of this without test accounts

/**
 * Inputs to {@link resolveTeeSigner}. Extracted so the helper is callable
 * from tests without standing up the full relayer bootstrap.
 */
export interface ResolveTeeSignerArgs {
  /** Pre-constructed signer (test override; short-circuits env resolution). */
  configTeeSigner?: ITEESigner
  /** Bridge context fully resolved against on-chain values
   *  (rollupVersion fetched from `nodeInfo`, l2Bridge populated for remote). */
  bridgeContext: BridgeContext
  /** L1 RPC URL — used when constructing the remote signer's viem client. */
  l1RpcUrl: string
  /** L1 chain definition — same. */
  l1Chain: Chain
  /** L1 `TEEPortal` contract address. */
  portalAddress: Hex
  /** Whether the resolved `l2Bridge` is the placeholder
   *  (`AztecAddress.ZERO`); used to gate the remote path. */
  l2BridgeIsPlaceholder: boolean
  /** Enclave /rpc endpoint from the oxide manifest tuple — REQUIRED for the
   *  remote path. No env var anymore: the enclave IP rolls on every oxide
   *  redeploy, so it must come from the same tuple snapshot as
   *  `portalAddress` (attestation couples the two). */
  enclaveUrl?: string
  /** Logger for the chosen-path INFO line. */
  logger: Logger
  /** Env source. Defaults to `process.env`; tests inject. */
  env?: NodeJS.ProcessEnv
}

/**
 * Pick between `RemoteTEESignerClient` and `LocalTEESignerClient` based on
 * `TEE_BACKEND` env var. Pure-ish (only env reads + signer-factory calls);
 * tested directly in `test/tee/resolveTeeSigner.test.ts` rather than
 * through the full `createRelayerBackend` integration path.
 *
 * Switch shape:
 *   - `TEE_BACKEND=local` (default) → existing
 *     `LocalTEESignerClient.fromEnv(bridgeContext)`. Requires `TEE_SECP_SK`
 *     env var (32-byte hex); throws if missing. Warns (but doesn't throw)
 *     if the obsolete `TEE_GRUMPKIN_SK` is still set in env — that variable
 *     became dead code when oxide commit 38f4ee0 dropped Grumpkin Schnorr
 *     signing from the enclave.
 *   - `TEE_BACKEND=remote` → `RemoteTEESignerClient.connect(...)`.
 *     Requires `args.enclaveUrl` (resolved from the oxide manifest tuple —
 *     no env var; the IP rolls on every oxide redeploy) AND a resolved
 *     `L2_BRIDGE_ADDRESS` (not the placeholder) — remote `withBridgeContext`
 *     is non-rebindable, so the context must be final before construction.
 *     Rejects `TEE_SECP_SK` being set alongside (mixed signals).
 *     Warns on `TEE_GRUMPKIN_SK` being set (now-obsolete; remote enclave
 *     supplies its own identity regardless).
 *   - Unknown `TEE_BACKEND` values throw at startup.
 *
 * `configTeeSigner` short-circuits both paths (test override).
 */
export async function resolveTeeSigner(args: ResolveTeeSignerArgs): Promise<ITEESigner> {
  const {
    configTeeSigner,
    bridgeContext,
    l1RpcUrl,
    l1Chain,
    portalAddress,
    l2BridgeIsPlaceholder,
    enclaveUrl,
    logger,
    env = process.env,
  } = args

  if (configTeeSigner) {
    return configTeeSigner
  }

  const backendRaw = (env.TEE_BACKEND ?? "local").trim()
  const backend = backendRaw === "" ? "local" : backendRaw
  if (backend !== "local" && backend !== "remote") {
    throw new Error(
      `TEE_BACKEND must be "local" or "remote" (got "${backendRaw}"). ` +
        `Default is "local"; set "remote" to use the oxide enclave (its URL ` +
        `resolves at runtime from the oxide env-registry manifest).`,
    )
  }

  if (backend === "remote") {
    const url = (enclaveUrl ?? "").trim()
    if (!url) {
      throw new Error(
        `TEE_BACKEND=remote requires an oxide manifest tuple (live or cached) to supply the ` +
          `enclave URL — none resolved. Check manifest reachability and the profile selection ` +
          `(OXIDE_ENV_REGISTRY_URL + OXIDE_VERSION env pair, else the OXIDE_ENV_PROFILES ` +
          `default for this network in @obsidion/core).`,
      )
    }
    if (l2BridgeIsPlaceholder) {
      throw new Error(
        `TEE_BACKEND=remote requires the L2 bridge address to be resolved before signer construction. ` +
          `The bridge-relayer's app.ts populates this from the address-registry's ` +
          `assertedToken.<network> slot via ContractService.getContractAddress("assertedToken"); ` +
          `make sure (a) the address-registry service is reachable (ADDRESS_REGISTRY_URL), and ` +
          `(b) deployed-contracts.json has assertedToken.<network> populated. ` +
          `The remote signer's bridgeContext is baked at enclave boot and cannot be rebound, ` +
          `so the L2 bridge must be known before connect.`,
      )
    }
    if (env.TEE_GRUMPKIN_SK) {
      logger.warn(
        "TEE_GRUMPKIN_SK is set but no longer used — the enclave dropped " +
          "Grumpkin Schnorr signing (oxide commit 38f4ee0). Remove this env " +
          "var from your .env / secrets.",
      )
    }
    if (env.TEE_SECP_SK) {
      throw new Error(
        `TEE_BACKEND=remote conflicts with TEE_SECP_SK. ` +
          `Mixed signals: the remote enclave provides the signing identity. ` +
          `Unset TEE_SECP_SK or switch to TEE_BACKEND=local.`,
      )
    }

    // Bound the L1 reads inside RemoteTeeSigner.connect (portal.getTeeBinding,
    // portal.isPcr0Approved) with the same 10s ceiling we use mobile-side.
    const viemClient = createPublicClient({
      chain: l1Chain,
      transport: http(l1RpcUrl, { timeout: 10_000 }),
    })

    const signer = await RemoteTEESignerClient.connect(
      url,
      bridgeContext,
      viemClient as any,
      portalAddress,
    )

    logger.info(
      `Using remote TEE signer at ${url}: ethAddress=${signer.ethAddress.toString()} ` +
        `chainId=${bridgeContext.l1ChainId} portal=${portalAddress} ` +
        `l2Portal=${bridgeContext.l2Portal.toString().slice(0, 10)}... ` +
        `rollupVersion=${bridgeContext.rollupVersion}`,
    )
    return signer
  }

  // local
  logger.info(
    `Using local TEE signer from env key (TEE_SECP_SK); ` +
      `bridgeContext.rollupVersion=${bridgeContext.rollupVersion}`,
  )
  return await LocalTEESignerClient.fromEnv(bridgeContext, env)
}

/**
 * Convenience: fetch `nodeInfo.rollupVersion` from a node client.
 * Surfaces an explicit error if the field is missing so we don't silently
 * fall back to `0n` for the remote path.
 */
async function fetchRollupVersion(node: AztecNode): Promise<bigint> {
  const info = await node.getNodeInfo()
  if (typeof info.rollupVersion !== "bigint" && typeof info.rollupVersion !== "number") {
    throw new Error(
      `node.getNodeInfo().rollupVersion is missing or wrong type (got ${typeof info.rollupVersion}); ` +
        `remote TEE signer requires the real rollup version to match the enclave's baked context.`,
    )
  }
  return typeof info.rollupVersion === "bigint" ? info.rollupVersion : BigInt(info.rollupVersion)
}

export interface RelayerBackendConfig {
  aztecNodeUrl: string
  /** Raw L1 private key (dev tier). One of relayerPrivateKey or l1EoaKmsKeyArn must be set. */
  relayerPrivateKey?: Hex
  /** AWS KMS key ARN for L1 EOA (staging/prod). HSM-backed signing. */
  l1EoaKmsKeyArn?: string
  l1RpcUrl: string
  l1ChainId: bigint
  l1Chain: Chain
  portalAddress: Address
  tokenAddress: Address
  factoryAddress?: Address
  l2BridgeAddress?: AztecAddress
  l2TokenAddress?: AztecAddress
  l2TimeoutSeconds?: number
  network?: Network
  dataDirectory?: string
  /** Admin secret key — required. Derives the admin account deterministically. */
  adminSecretKey: string
  /** Optional separate relayer secret key. If not provided, admin acts as relayer. */
  relayerSecretKey?: string
  /** Override SponsoredFPC address (use custom FPC instead of Aztec Labs default) */
  sponsoredFpcAddress?: string
  /** PasswordFPC secret (FPC_PASSWORD). Required on testnet+ — the relayer pays L2 claim fees
   *  via the PasswordFPC there and fails closed without it. Unused on sandbox. */
  fpcPassword?: string
  /** Block window size for historical event recovery (default 10, raise for paid RPC tiers) */
  logScanChunkBlocks?: number
  /** Total blocks to look back when recovering historical events (default 100k) */
  logScanLookbackBlocks?: number
  /** Pre-constructed TEE signer (e.g. from `LocalTEESignerClient.ephemeral`
   *  in tests). If omitted, falls back to `LocalTEESignerClient.fromEnv` which
   *  requires `TEE_GRUMPKIN_SK` and `TEE_SECP_SK` env vars. */
  teeSigner?: ITEESigner
  /** Address-registry URL for the inner ContractService. Falls back to
   *  process.env.ADDRESS_REGISTRY_URL for callers (tests/scripts) that rely
   *  on env config; app.ts passes its resolved config value. */
  addressRegistryUrl?: string
  /** Oxide env-profile override for the inner ContractService (deployment-level
   *  selection via OXIDE_ENV_REGISTRY_URL/OXIDE_VERSION; see manifestRoll.ts). */
  oxideEnvProfile?: OxideEnvProfile | null
  /** The oxide tuple the caller's boot reads were derived from (app.ts reads
   *  portal/token/l2 through the overlay, then hands the SAME tuple here).
   *  Supplies the remote signer's enclave URL and is asserted against this
   *  instance's resolved tuple so one boot can never mix snapshots (R3). */
  oxideTupleSnapshot?: OxideEnvTuple
}

export interface RelayerBackendResult {
  backend: ObsidionWalletBackend
  adminAccount: BaseAccount
  relayerAccount: BaseAccount
  bridgeService: BridgeService
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  contractService: ContractService
  store: IRelayerStore
  /** Present only on the remote TEE path: swap the signer to a new enclave
   *  URL (same bridgeContext — valid ONLY for enclaveUrl/pcr0-only rolls;
   *  portal/l2Token rolls must drain-and-exit instead). Reaches both the
   *  claim and withdraw paths via BridgeService.setTeeSigner. */
  reconnectRemoteTeeSigner?: (enclaveUrl: string) => Promise<void>
}

export async function createRelayerBackend(
  config: RelayerBackendConfig,
  store: IRelayerStore,
): Promise<RelayerBackendResult> {
  const logger = createLogger("RelayerBackend")
  const aztecNode = createAztecNodeClient(config.aztecNodeUrl)

  const proverEnabled = config.network !== Network.SANDBOX
  const backend = await ObsidionWalletBackend.create(aztecNode, {
    dataDirectory: config.dataDirectory ?? `pxe-relayer-${Date.now()}`,
    proverEnabled,
  })
  logger.info(`PXE created (prover: ${proverEnabled ? "enabled" : "disabled"})`)

  // Register sponsored FPC
  let sponsoredFeePaymentMethod: any

  if (config.sponsoredFpcAddress) {
    // Use custom SponsorFPC (deployed on testnet)
    const fpcDeployer = new FPCDeployer(backend)
    sponsoredFeePaymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC(
      config.sponsoredFpcAddress,
    )
    logger.info(`Using custom SponsorFPC: ${config.sponsoredFpcAddress.slice(0, 10)}...`)
  } else {
    // Use Aztec Labs default SponsoredFPC (sandbox)
    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await backend.pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })
    sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(backend.pxe)
  }

  // Admin account — required, derived deterministically from secret key
  const { Fr } = await import("@aztec/aztec.js/fields")
  const adminSecretKey = Fr.fromString(config.adminSecretKey)
  const adminAccount = (await backend.getAdminAccount(
    adminSecretKey,
    Fr.ONE,
  )) as unknown as BaseAccount
  console.log(`  Admin account: ${adminAccount.getAddress().toString().slice(0, 10)}...`)

  // Relayer account — optional separate key. If not provided, admin acts as relayer.
  let relayerAccount: BaseAccount = adminAccount
  if (config.relayerSecretKey) {
    const relayerSecretKey = Fr.fromString(config.relayerSecretKey)
    relayerAccount = (await backend.getAdminAccount(
      relayerSecretKey,
      Fr.ONE,
    )) as unknown as BaseAccount
    console.log(`  Relayer account: ${relayerAccount.getAddress().toString().slice(0, 10)}...`)
  } else {
    console.log(`  Relayer account: admin (no separate RELAYER_SECRET_KEY)`)
  }

  const networkType: Network = config.network ?? Network.SANDBOX

  // Initialize ContractService singleton. Pass the address-registry URL (6th
  // arg) and fetch it, exactly like the JWK cron — without this the instance
  // only knows the two manual overrides below, so resolvePasswordFpc can't find
  // the PasswordFPC (or any other registry contract) and fails closed. Only
  // reachable on testnet+ (sandbox skips the PasswordFPC block), which is why
  // it didn't surface until the staging bring-up.
  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, networkType)
  const contractService = ContractService.getInstance(
    storage,
    aztecNode,
    backend.pxe,
    networkType,
    {
      useHardcodedArtifact: true,
      useLocalArtifactForToken: true,
      ...(config.oxideEnvProfile !== undefined ? { oxideEnvProfile: config.oxideEnvProfile } : {}),
    },
    config.addressRegistryUrl ?? process.env.ADDRESS_REGISTRY_URL,
  )
  // app.ts fetches the registry then resetInstance()s the singleton, so this
  // fresh instance starts EMPTY. Load the full registry now — resolvePasswordFpc
  // below needs passwordFPC, which (unlike assertedToken/USDC) is not handed in
  // via config. The config overrides below still win for assertedToken/USDC
  // because they run after this fetch.
  await contractService.fetchAddressesForRegistry()

  // One tuple per boot (R3): the portal/token/l2 values in `config` were read
  // through the FIRST ContractService instance's overlay (app.ts) and arrive
  // here alongside that instance's tuple snapshot. This fresh instance
  // re-resolves the manifest (its in-memory storage has no cache); if it
  // applied a DIFFERENT tuple, the boot would mix snapshots — abort instead
  // (app.ts's bounded retry, then the supervisor, re-resolves consistently).
  // A null live tuple (manifest blipped between the two fetches) is fine:
  // the snapshot stays authoritative for this boot.
  if (config.oxideTupleSnapshot) {
    const oxideClient = contractService.getOxideClient()
    await oxideClient?.initialize()
    const live = oxideClient?.getCurrentTuple()
    if (
      live &&
      (live.portal !== config.oxideTupleSnapshot.portal ||
        live.l2Token !== config.oxideTupleSnapshot.l2Token ||
        live.enclaveUrl !== config.oxideTupleSnapshot.enclaveUrl)
    ) {
      throw new Error(
        `oxide manifest tuple changed during boot (snapshot ts ${config.oxideTupleSnapshot.timestamp} ` +
          `vs live ts ${live.timestamp}) — boot-time roll; aborting so the retry/supervisor ` +
          `re-resolves one consistent snapshot.`,
      )
    }
  }

  // Override contract addresses from config (registry may have stale addresses).
  // Token and bridge are the same consolidated assertedToken contract — the
  // legacy separate "USDC" registry write is gone with that contract identity.
  if (config.l2BridgeAddress) {
    await storage.setContractAddress("assertedToken", config.l2BridgeAddress)
    logger.info(`Overriding bridge address: ${config.l2BridgeAddress.toString().slice(0, 10)}...`)
  }

  // testnet+ pays L2 claim fees via the PasswordFPC (fail closed — never the drainable
  // SponsorFPC). resolvePasswordFpc validates the secret, discovers the address from the registry,
  // and registers it on the relayer PXE so claim simulation can resolve fee_entrypoint_private; the
  // {address, password} source is handed to BridgeService → L2Claimer (which builds the payment
  // method per attempt). It throws on any failure. Sandbox keeps the sponsored default above.
  let passwordFpc: PasswordFpcSource | undefined
  if (networkType !== Network.SANDBOX) {
    passwordFpc = await resolvePasswordFpc(
      { contractService, node: aztecNode, pxe: backend.pxe },
      config.fpcPassword,
    )
    logger.info(`Using PasswordFPC: ${passwordFpc.address.toString().slice(0, 10)}...`)
  }

  const l2BridgePlaceholder = AztecAddress.ZERO

  // Resolve the L1 signer up front. Staging passes l1EoaKmsKeyArn and we
  // build a viem LocalAccount via KMS (private material never leaves the
  // HSM). Dev passes a raw private key. Either-or; never both. Named
  // `l1RelayerAccount` to disambiguate from the L2 `relayerAccount`
  // (BaseAccount) declared below.
  let l1RelayerAccount: LocalAccount | undefined
  if (config.l1EoaKmsKeyArn) {
    l1RelayerAccount = await createKmsAccount({ keyArn: config.l1EoaKmsKeyArn })
    logger.info(`L1 signer: KMS (address ${l1RelayerAccount.address})`)
  } else if (config.relayerPrivateKey) {
    logger.info("L1 signer: raw private key (dev tier)")
  }

  const bridgeServiceConfig: BridgeServiceConfig = {
    l1Config: {
      l1RpcUrl: config.l1RpcUrl,
      chainId: config.l1ChainId,
      portalAddress: config.portalAddress,
      tokenAddress: config.tokenAddress,
      l2BridgeAddress: config.l2BridgeAddress ?? AztecAddress.ZERO,
      factoryAddress: config.factoryAddress!,
    },
    relayerPrivateKey: config.relayerPrivateKey,
    relayerAccount: l1RelayerAccount,
    l1Chain: config.l1Chain,
    l1ChainId: config.l1ChainId,
    l2TimeoutSeconds: config.l2TimeoutSeconds ?? 300,
    network: networkType,
    logScanChunkBlocks: config.logScanChunkBlocks,
    logScanLookbackBlocks: config.logScanLookbackBlocks,
    feePaymentMethod: sponsoredFeePaymentMethod,
    passwordFpc,
  }

  // TEE signer: caller-supplied (test/setup scripts) or env-resolved
  // (production). Two paths via `TEE_BACKEND` (see `resolveTeeSigner`):
  //   - `local`  : LocalTEESignerClient.fromEnv(...) — sandbox / tests.
  //                bridgeContext can be a draft (l2Bridge=ZERO, rollupVersion=0n)
  //                because LocalTEESignerClient is rebound later via
  //                `bridgeService.setTeeSigner(signer.withBridgeContext({...}))`
  //                once the real L2 bridge is deployed.
  //   - `remote` : RemoteTEESignerClient.connect(...) — testnet / prod.
  //                bridgeContext MUST be fully resolved (real l2Bridge,
  //                real rollupVersion) because the remote wrapper's
  //                withBridgeContext is non-rebindable.
  // Fetch rollupVersion from the node so both paths get a real value.
  const rollupVersion = await fetchRollupVersion(aztecNode)
  const draftBridgeContext: BridgeContext = {
    l1Portal: EthAddress.fromString(config.portalAddress),
    l1ChainId: config.l1ChainId,
    // v5 PortalContext field: l2Bridge → l2Portal.
    l2Portal: config.l2BridgeAddress ?? l2BridgePlaceholder,
    rollupVersion,
  }
  const teeSigner = await resolveTeeSigner({
    configTeeSigner: config.teeSigner,
    bridgeContext: draftBridgeContext,
    l1RpcUrl: config.l1RpcUrl,
    l1Chain: config.l1Chain,
    portalAddress: config.portalAddress,
    l2BridgeIsPlaceholder:
      !config.l2BridgeAddress || config.l2BridgeAddress.equals(l2BridgePlaceholder),
    enclaveUrl: config.oxideTupleSnapshot?.enclaveUrl,
    logger,
  })

  const bridgeService = new BridgeService(
    bridgeServiceConfig,
    backend,
    adminAccount as BaseAccount,
    teeSigner,
    relayerAccount as BaseAccount,
  )

  // Remote path only: in-place signer swap for enclaveUrl/pcr0-only rolls.
  // The bridgeContext is the SAME (portal/l2Bridge/rollupVersion unchanged by
  // definition of a reconnect-class roll); the fresh connect re-verifies the
  // new enclave's attestation against the on-chain portal binding.
  let reconnectRemoteTeeSigner: ((enclaveUrl: string) => Promise<void>) | undefined
  if ((process.env.TEE_BACKEND ?? "").trim() === "remote" && !config.teeSigner) {
    reconnectRemoteTeeSigner = async (newEnclaveUrl: string) => {
      const viemClient = createPublicClient({
        chain: config.l1Chain,
        transport: http(config.l1RpcUrl, { timeout: 10_000 }),
      })
      const signer = await RemoteTEESignerClient.connect(
        newEnclaveUrl,
        draftBridgeContext,
        viemClient as any,
        config.portalAddress,
      )
      await bridgeService.setTeeSigner(signer)
      logger.info(`Remote TEE signer reconnected at ${newEnclaveUrl}`)
    }
  }

  // Register L2 contract artifacts on PXE so public function simulation works.
  // When the relayer processes a sweep, the PXE needs to resolve public_dispatch
  // on both the bridge and token contracts during transaction simulation.
  if (config.l2BridgeAddress && config.l2BridgeAddress !== l2BridgePlaceholder) {
    try {
      const bridgeArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.assertedToken,
      )
      const bridgeInstance = await aztecNode.getContract(config.l2BridgeAddress)
      if (bridgeInstance) {
        await backend.pxe.registerContract({ instance: bridgeInstance, artifact: bridgeArtifact })
        logger.info(
          `Registered bridge artifact on PXE: ${config.l2BridgeAddress.toString().slice(0, 10)}...`,
        )
      }
    } catch (err) {
      logger.warn(`Could not register bridge artifact: ${err}`)
    }
  }

  if (config.l2TokenAddress) {
    try {
      const tokenAddr = config.l2TokenAddress!
      const tokenArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.assertedToken,
      )
      const tokenInstance = await aztecNode.getContract(tokenAddr)
      if (tokenInstance) {
        await backend.pxe.registerContract({ instance: tokenInstance, artifact: tokenArtifact })
        logger.info(
          `Registered token artifact on PXE: ${config.l2TokenAddress.toString().slice(0, 10)}...`,
        )
      }

      // Initialize L2 claimer with the token address so processDeposit can claim on L2
      await bridgeService.initializeL2ClaimerWithToken(tokenAddr)
      logger.info(
        `L2Claimer initialized with token: ${config.l2TokenAddress.toString().slice(0, 10)}...`,
      )
    } catch (err) {
      logger.warn(`Could not register token artifact: ${err}`)
    }
  }

  return {
    backend,
    adminAccount: adminAccount as BaseAccount,
    relayerAccount: relayerAccount as BaseAccount,
    bridgeService,
    sponsoredFeePaymentMethod,
    contractService,
    store,
    reconnectRemoteTeeSigner,
  }
}
