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
import type { Chain, Hex } from "viem"
import { createLogger } from "@aztec/foundation/log"

import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { BridgeService, type BridgeServiceConfig } from "./BridgeService.js"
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
import type { Address } from "viem/accounts"
import type { IRelayerStore } from "./db/IRelayerStore.js"
import { resolvePasswordFpc, type PasswordFpcSource } from "../../src/fpc/resolvePasswordFpc.js"

// TODO: Make a version of this without test accounts

export interface RelayerBackendConfig {
  aztecNodeUrl: string
  relayerPrivateKey?: Hex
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
}

export interface RelayerBackendResult {
  backend: ObsidionWalletBackend
  adminAccount: BaseAccount
  relayerAccount: BaseAccount
  bridgeService: BridgeService
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  contractService: ContractService
  store: IRelayerStore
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

  // Initialize ContractService singleton
  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, networkType)
  const contractService = ContractService.getInstance(
    storage,
    aztecNode,
    backend.pxe,
    networkType,
    {
      useHardcodedArtifact: true,
      useLocalArtifactForToken: true,
    },
  )

  // Override contract addresses from config (registry may have stale addresses)
  if (config.l2BridgeAddress) {
    await storage.setContractAddress("obsidionTokenBridge", config.l2BridgeAddress)
    logger.info(`Overriding bridge address: ${config.l2BridgeAddress.toString().slice(0, 10)}...`)
  }
  if (config.l2TokenAddress) {
    await storage.setContractAddress("USDC", config.l2TokenAddress)
    logger.info(`Overriding token address: ${config.l2TokenAddress.toString().slice(0, 10)}...`)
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
    l1Chain: config.l1Chain,
    l1ChainId: config.l1ChainId,
    l2TimeoutSeconds: config.l2TimeoutSeconds ?? 300,
    network: networkType,
    logScanChunkBlocks: config.logScanChunkBlocks,
    logScanLookbackBlocks: config.logScanLookbackBlocks,
    feePaymentMethod: sponsoredFeePaymentMethod,
    passwordFpc,
  }

  const bridgeService = new BridgeService(
    bridgeServiceConfig,
    backend,
    adminAccount as BaseAccount,
    relayerAccount as BaseAccount,
  )

  // Register L2 contract artifacts on PXE so public function simulation works.
  // When the relayer processes a sweep, the PXE needs to resolve public_dispatch
  // on both the bridge and token contracts during transaction simulation.
  if (config.l2BridgeAddress && config.l2BridgeAddress !== l2BridgePlaceholder) {
    try {
      const bridgeArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.obsidionTokenBridge,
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
      const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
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
  }
}
