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
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import type { Chain } from "viem"

import { ObsidionWalletBackend } from "../../src/ObsidionWalletBackend.js"
import { BridgeService, type BridgeServiceConfig } from "./BridgeService.js"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  DEFAULT_CONTRACTS,
} from "@obsidion/sdk"

// TODO: Make a version of this without test accounts

export interface RelayerBackendConfig {
  aztecNodeUrl: string
  relayerPrivateKey: `0x${string}`
  l1RpcUrl: string
  l1ChainId: bigint
  l1Chain: Chain
  policyAddress: `0x${string}`
  portalAddress: `0x${string}`
  tokenAddress: `0x${string}`
  factoryAddress?: `0x${string}`
  l2BridgeAddress?: `0x${string}`
  l2TokenAddress?: `0x${string}`
  l2TimeoutSeconds?: number
  isSandbox?: boolean
  dataDirectory?: string
  accountIndex?: number
}

export interface RelayerBackendResult {
  backend: ObsidionWalletBackend
  adminAccount: BaseAccount
  bridgeService: BridgeService
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  contractService: ContractService
}

export async function createRelayerBackend(
  config: RelayerBackendConfig,
): Promise<RelayerBackendResult> {
  const aztecNode = createAztecNodeClient(config.aztecNodeUrl)

  const backend = await ObsidionWalletBackend.create(aztecNode, {
    dataDirectory: config.dataDirectory ?? `pxe-relayer-${Date.now()}`,
  })

  // Register sponsored FPC
  const sponsoredFPCInstance = await getSponsoredFPCInstance()
  await backend.pxe.registerContract({
    instance: sponsoredFPCInstance,
    artifact: SponsoredFPCContractArtifact,
  })

  // Create admin account from test accounts
  const accountsData = await getInitialTestAccountsData()
  const deployerData = accountsData[config.accountIndex ?? 2]
  const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(backend.pxe)
  const { account: adminAccount } = await backend.createAdminAccount(
    deployerData.secret,
    deployerData.salt,
    undefined,
    sponsoredFeePaymentMethod,
  )

  // Initialize ContractService singleton
  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, "sandbox")
  const contractService = ContractService.getInstance(storage, aztecNode, backend.pxe, "sandbox", {
    useHardcodedArtifact: true,
    useLocalArtifactForToken: true,
  })

  const l2BridgePlaceholder = ("0x" + "00".repeat(32)) as `0x${string}`

  const bridgeServiceConfig: BridgeServiceConfig = {
    l1Config: {
      l1RpcUrl: config.l1RpcUrl,
      chainId: config.l1ChainId,
      policyAddress: config.policyAddress,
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
  }

  const bridgeService = new BridgeService(bridgeServiceConfig, backend, adminAccount)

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
    } catch (err) {
      console.warn(`  Could not register token artifact: ${err}`)
    }
  }

  return {
    backend,
    adminAccount,
    bridgeService,
    sponsoredFeePaymentMethod,
    contractService,
  }
}
