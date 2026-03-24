/**
 * Bridge Service - Orchestrates the full L1→L2 bridging flow
 *
 * Uses SweepManager (CREATE2 stealth deposits) for L1 operations
 * and L2Claimer for claiming tokens on L2.
 */

import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { createLogger, type Logger } from "@aztec/foundation/log"
import {
  BridgeManager,
  SweepManager,
  type BridgeManagerConfig,
  type StealthSweepResult,
  type SweepManagerConfig,
} from "@obsidion/l1-bridge"
import { L2Claimer, type L2ClaimerConfig, type ClaimParams } from "./L2Claimer.js"
import { L1Withdrawer, type L1WithdrawerConfig } from "./L1Withdrawer.js"
import { ServiceContractBase, ObsidionTokenBridgeContract } from "@obsidion/sdk"
import type { ObsidionWalletBackend } from "../../src/ObsidionWalletBackend.js"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import type { TxReceipt } from "@aztec/stdlib/tx"
import type { Chain } from "viem"
import type { BridgeResult } from "./types.js"
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"

/**
 * Configuration for BridgeService
 */
export interface BridgeServiceConfig {
  /** L1 BridgeManager configuration */
  l1Config: BridgeManagerConfig
  /** Relayer private key (for sponsoring L1 txs) */
  relayerPrivateKey: `0x${string}`
  /** L1 chain definition */
  l1Chain: Chain
  /** L1 chain ID (for bridge deployment) */
  l1ChainId: bigint
  /** Timeout for L2 operations (in seconds) */
  l2TimeoutSeconds?: number
  /** Whether running in sandbox mode */
  isSandbox?: boolean
  /** StealthDepositFactory address (required for sweep operations) */
  factoryAddress?: `0x${string}`
}

/**
 * Parameters for deploying the L2 bridge
 */
export interface DeployL2BridgeParams {
  adminAddress?: AztecAddress
  tokenAddress: AztecAddress
  portalAddress: `0x${string}`
}

export class BridgeService extends ServiceContractBase {
  private bridgeManager: BridgeManager
  private sweepManager?: SweepManager
  private l2Claimer?: L2Claimer
  private l1Withdrawer?: L1Withdrawer
  private serviceLogger: Logger
  private serviceConfig: BridgeServiceConfig
  private adminAccount: BaseAccount
  private tokenAddress?: AztecAddress

  constructor(
    config: BridgeServiceConfig,
    wallet: ObsidionWalletBackend,
    adminAccount: BaseAccount,
  ) {
    super("obsidionTokenBridge", wallet, undefined, adminAccount)

    this.serviceConfig = config
    this.adminAccount = adminAccount
    this.serviceLogger = createLogger("BridgeService")

    // L1 read operations (balance checks)
    this.bridgeManager = new BridgeManager(config.l1Config)

    // CREATE2 stealth sweep flow
    if (config.factoryAddress) {
      const sweepConfig: SweepManagerConfig = {
        l1RpcUrl: config.l1Config.l1RpcUrl,
        chainId: config.l1Config.chainId,
        factoryAddress: config.factoryAddress,
        portalAddress: config.l1Config.portalAddress,
        tokenAddress: config.l1Config.tokenAddress,
      }
      this.sweepManager = new SweepManager(sweepConfig)
      this.sweepManager.setRelayer(config.relayerPrivateKey, config.l1Chain as any)
    }
  }

  // ===========================================================================
  // L2 Bridge Deployment & Config
  // ===========================================================================

  async deployL2Bridge(
    params: DeployL2BridgeParams,
    sendOptions?: SendInteractionOptions,
  ): Promise<ObsidionTokenBridgeContract> {
    const adminAddress = params.adminAddress ?? this.adminAccount.getAddress()

    this.serviceLogger.info("Deploying L2 bridge contract...")

    const deployed = await this.deployContract(
      [
        adminAddress,
        params.tokenAddress,
        EthAddress.fromString(params.portalAddress),
        new Fr(this.serviceConfig.l1ChainId),
      ],
      sendOptions,
    )

    if (!deployed) {
      throw new Error("Failed to deploy L2 bridge contract")
    }

    this.serviceLogger.info(`L2 bridge deployed at: ${deployed.address.toString()}`)
    await this.initializeL2Claimer()
    return deployed as ObsidionTokenBridgeContract
  }

  async setToken(
    tokenAddress: AztecAddress,
    sendOptions?: SendInteractionOptions,
  ): Promise<TxReceipt> {
    const bridge = await this.getBridgeContract()
    this.serviceLogger.info(`Setting token on bridge to: ${tokenAddress.toString()}`)

    const result = await bridge.methods
      .set_token(tokenAddress)
      .send(sendOptions ?? { from: this.adminAccount.getAddress() })

    const receipt = (result as any).receipt ?? result
    this.tokenAddress = tokenAddress
    await this.initializeL2Claimer()
    return receipt
  }

  async initializeL2ClaimerWithToken(tokenAddress: AztecAddress): Promise<void> {
    this.tokenAddress = tokenAddress
    await this.initializeL2Claimer()
  }

  private async initializeL2Claimer(): Promise<void> {
    if (!this.tokenAddress) {
      this.serviceLogger.warn("L2Claimer not initialized - tokenAddress not set")
      return
    }

    const bridgeAddress = await this.getContractAddress()
    const bridgeArtifact = await this.contractService.getArtifactForContract(this.contractName)

    this.l2Claimer = new L2Claimer(
      this.wallet as ObsidionWalletBackend,
      this.adminAccount,
      {
        bridgeAddress,
        bridgeArtifact,
        tokenAddress: this.tokenAddress,
        portalAddress: this.serviceConfig.l1Config.portalAddress,
        l1ChainId: this.serviceConfig.l1ChainId,
        timeoutSeconds: this.serviceConfig.l2TimeoutSeconds ?? 300,
        isSandbox: this.serviceConfig.isSandbox ?? true,
      },
    )
  }

  private async initializeL1Withdrawer(): Promise<void> {
    const nodeInfo = await (this.wallet as ObsidionWalletBackend).node.getNodeInfo()

    this.l1Withdrawer = new L1Withdrawer(
      (this.wallet as ObsidionWalletBackend).node,
      this.wallet as ObsidionWalletBackend,
      this.adminAccount,
      {
        portalAddress: this.serviceConfig.l1Config.portalAddress,
        tokenAddress: this.serviceConfig.l1Config.tokenAddress,
        outboxAddress: nodeInfo.l1ContractAddresses.outboxAddress.toString() as `0x${string}`,
        rollupAddress: nodeInfo.l1ContractAddresses.rollupAddress.toString() as `0x${string}`,
        l1RpcUrl: this.serviceConfig.l1Config.l1RpcUrl,
        relayerPrivateKey: this.serviceConfig.relayerPrivateKey,
        l1Chain: this.serviceConfig.l1Chain,
        timeoutSeconds: this.serviceConfig.l2TimeoutSeconds ?? 300,
        isSandbox: this.serviceConfig.isSandbox ?? true,
      },
    )
  }

  async registerBridgeContracts(): Promise<void> {
    const bridgeAddress = await this.getContractAddress()
    await this.contractService.registerContractWithAddress(bridgeAddress, "obsidionTokenBridge")

    if (this.tokenAddress) {
      await this.contractService.registerContractWithAddress(this.tokenAddress, "USDC")
    }
  }

  // ===========================================================================
  // Accessors
  // ===========================================================================

  async getBridgeAddress(): Promise<AztecAddress> {
    return this.getContractAddress()
  }

  async getBridgeContract(): Promise<ObsidionTokenBridgeContract> {
    return (await this.getContract()) as ObsidionTokenBridgeContract
  }

  getBridgeManager(): BridgeManager {
    return this.bridgeManager
  }

  getSweepManager(): SweepManager {
    if (!this.sweepManager) {
      throw new Error("SweepManager not configured. Set factoryAddress in config.")
    }
    return this.sweepManager
  }

  getL2Claimer(): L2Claimer {
    if (!this.l2Claimer) {
      throw new Error("L2 claimer not initialized. Deploy the bridge first with deployL2Bridge()")
    }
    return this.l2Claimer
  }

  // ===========================================================================
  // L1 Operations
  // ===========================================================================

  async getDepositBalance(eoaAddress: `0x${string}`): Promise<bigint> {
    return this.bridgeManager.getDepositBalance(eoaAddress)
  }

  // ===========================================================================
  // L2 Operations
  // ===========================================================================

  async claimOnL2(
    params: ClaimParams,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<TxReceipt> {
    return this.getL2Claimer().claimPrivate(params, feePaymentMethod)
  }

  // ===========================================================================
  // L2→L1 Withdrawal
  // ===========================================================================

  async withdrawFromL1(params: {
    blockNumber: number
    amount: bigint
    recipient: `0x${string}`
    l2TxHash: string
  }): Promise<`0x${string}`> {
    if (!this.l1Withdrawer) {
      await this.initializeL1Withdrawer()
    }

    return this.l1Withdrawer!.withdrawToL1({
      blockNumber: params.blockNumber,
      amount: params.amount,
      recipient: params.recipient,
      l2BridgeAddress: await this.getContractAddress(),
      l2TxHash: params.l2TxHash,
    })
  }

  // ===========================================================================
  // Full Flow: Stealth Sweep + L2 Claim
  // ===========================================================================

  async processDeposit(
    salt: `0x${string}`,
    recipientHash: `0x${string}`,
    refundAddress: `0x${string}`,
    recipient: AztecAddress,
    claimParams: Omit<ClaimParams, "amount" | "messageLeafIndex" | "recipientHash">,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<BridgeResult> {
    this.serviceLogger.info(`Processing stealth deposit for ${recipient.toString()}`)

    // Step 1: Deploy stealth contract + sweep via factory
    const sweep = await this.getSweepManager().submitSweep(salt, recipientHash, refundAddress)
    this.serviceLogger.info(`Sweep complete: ${sweep.txHash}`)
    this.serviceLogger.info(`  Amount: ${sweep.amount}, Message leaf: ${sweep.messageLeafIndex}`)

    // Step 2: Claim on L2
    const fullClaimParams: ClaimParams = {
      ...claimParams,
      amount: sweep.amount,
      messageLeafIndex: sweep.messageLeafIndex,
      recipientHash: sweep.recipientHash,
    }

    const claimReceipt = await this.claimOnL2(fullClaimParams, feePaymentMethod)

    this.serviceLogger.info(`Deposit processed: sweep=${sweep.txHash}, claim=${claimReceipt.txHash}`)

    return {
      sweep,
      claimReceipt,
      recipient,
      amount: sweep.amount,
    }
  }
}
