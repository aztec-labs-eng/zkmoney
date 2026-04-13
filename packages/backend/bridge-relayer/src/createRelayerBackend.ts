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
import type { Chain } from "viem"

import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { BridgeService, type BridgeServiceConfig } from "./BridgeService.js"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  DEFAULT_CONTRACTS,
} from "@obsidion/sdk"
import { FPCDeployer } from "../../fees/src/FPCDeployer.js"

// TODO: Make a version of this without test accounts

export interface RelayerBackendConfig {
  aztecNodeUrl: string
  relayerPrivateKey: `0x${string}`
  l1RpcUrl: string
  l1ChainId: bigint
  l1Chain: Chain
  portalAddress: `0x${string}`
  tokenAddress: `0x${string}`
  factoryAddress?: `0x${string}`
  l2BridgeAddress?: `0x${string}`
  l2TokenAddress?: `0x${string}`
  l2TimeoutSeconds?: number
  isSandbox?: boolean
  dataDirectory?: string
  /** Admin secret key — required. Derives the admin account deterministically. */
  adminSecretKey: string
  /** Optional separate relayer secret key. If not provided, admin acts as relayer. */
  relayerSecretKey?: string
  /** Override SponsoredFPC address (use custom FPC instead of Aztec Labs default) */
  sponsoredFpcAddress?: string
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
}

export async function createRelayerBackend(
  config: RelayerBackendConfig,
): Promise<RelayerBackendResult> {
  const aztecNode = createAztecNodeClient(config.aztecNodeUrl)

  const proverEnabled = !config.isSandbox
  const backend = await ObsidionWalletBackend.create(aztecNode, {
    dataDirectory: config.dataDirectory ?? `pxe-relayer-${Date.now()}`,
    proverEnabled,
  })
  console.log(`  PXE created (prover: ${proverEnabled ? "enabled" : "disabled"})`)

  // Register sponsored FPC
  let sponsoredFeePaymentMethod: any

  if (config.sponsoredFpcAddress) {
    // Use custom SponsorFPC (deployed on testnet)
    const fpcDeployer = new FPCDeployer(backend)
    sponsoredFeePaymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC(
      config.sponsoredFpcAddress,
    )
    console.log(`  Using custom SponsorFPC: ${config.sponsoredFpcAddress.slice(0, 10)}...`)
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
  const adminAccount = (await backend.getAdminAccount(adminSecretKey, Fr.ONE)) as unknown as BaseAccount
  console.log(`  Admin account: ${adminAccount.getAddress().toString().slice(0, 10)}...`)

  // Relayer account — optional separate key. If not provided, admin acts as relayer.
  let relayerAccount: BaseAccount = adminAccount
  if (config.relayerSecretKey) {
    const relayerSecretKey = Fr.fromString(config.relayerSecretKey)
    relayerAccount = (await backend.getAdminAccount(relayerSecretKey, Fr.ONE)) as unknown as BaseAccount
    console.log(`  Relayer account: ${relayerAccount.getAddress().toString().slice(0, 10)}...`)
  } else {
    console.log(`  Relayer account: admin (no separate RELAYER_SECRET_KEY)`)
  }

  const networkType = config.isSandbox ? "sandbox" : "testnet"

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
    await storage.setContractAddress(
      "obsidionTokenBridge",
      AztecAddress.fromString(config.l2BridgeAddress),
    )
    console.log(`  Overriding bridge address: ${config.l2BridgeAddress.slice(0, 10)}...`)
  }
  if (config.l2TokenAddress) {
    await storage.setContractAddress("USDC", AztecAddress.fromString(config.l2TokenAddress))
    console.log(`  Overriding token address: ${config.l2TokenAddress.slice(0, 10)}...`)
  }

  const l2BridgePlaceholder = ("0x" + "00".repeat(32)) as `0x${string}`

  const bridgeServiceConfig: BridgeServiceConfig = {
    l1Config: {
      l1RpcUrl: config.l1RpcUrl,
      chainId: config.l1ChainId,
      portalAddress: config.portalAddress,
      tokenAddress: config.tokenAddress,
      l2BridgeAddress: config.l2BridgeAddress ?? l2BridgePlaceholder,
    },
    relayerPrivateKey: config.relayerPrivateKey,
    l1Chain: config.l1Chain,
    l1ChainId: config.l1ChainId,
    l2TimeoutSeconds: config.l2TimeoutSeconds ?? 300,
    isSandbox: config.isSandbox ?? true,
    factoryAddress: config.factoryAddress,
    logScanChunkBlocks: config.logScanChunkBlocks,
    logScanLookbackBlocks: config.logScanLookbackBlocks,
    feePaymentMethod: sponsoredFeePaymentMethod,
  }

  const bridgeService = new BridgeService(bridgeServiceConfig, backend, adminAccount as BaseAccount, relayerAccount as BaseAccount)

  // Register L2 contract artifacts on PXE so public function simulation works.
  // When the relayer processes a sweep, the PXE needs to resolve public_dispatch
  // on both the bridge and token contracts during transaction simulation.
  if (config.l2BridgeAddress && config.l2BridgeAddress !== l2BridgePlaceholder) {
    try {
      const bridgeAddr = AztecAddress.fromString(config.l2BridgeAddress)
      const bridgeArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.obsidionTokenBridge,
      )
      const bridgeInstance = await aztecNode.getContract(bridgeAddr)
      if (bridgeInstance) {
        await backend.pxe.registerContract({ instance: bridgeInstance, artifact: bridgeArtifact })
        console.log(
          `  Registered bridge artifact on PXE: ${config.l2BridgeAddress.slice(0, 10)}...`,
        )
      }
    } catch (err) {
      console.warn(`  Could not register bridge artifact: ${err}`)
    }
  }

  if (config.l2TokenAddress) {
    try {
      const tokenAddr = AztecAddress.fromString(config.l2TokenAddress)
      const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
      const tokenInstance = await aztecNode.getContract(tokenAddr)
      if (tokenInstance) {
        await backend.pxe.registerContract({ instance: tokenInstance, artifact: tokenArtifact })
        console.log(`  Registered token artifact on PXE: ${config.l2TokenAddress.slice(0, 10)}...`)
      }

      // Initialize L2 claimer with the token address so processDeposit can claim on L2
      await bridgeService.initializeL2ClaimerWithToken(tokenAddr)
      console.log(`  L2Claimer initialized with token: ${config.l2TokenAddress.slice(0, 10)}...`)
    } catch (err) {
      console.warn(`  Could not register token artifact: ${err}`)
    }
  }

  return {
    backend,
    adminAccount: adminAccount as BaseAccount,
    relayerAccount: relayerAccount as BaseAccount,
    bridgeService,
    sponsoredFeePaymentMethod,
    contractService,
  }
}
