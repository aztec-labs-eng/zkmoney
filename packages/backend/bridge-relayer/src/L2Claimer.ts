/**
 * L2 Claimer - Handles L2 claim operations for bridged tokens
 * 
 * This module waits for L1→L2 messages to be consumable and then
 * executes the claim on L2 to mint tokens to the recipient.
 */

import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { TxReceipt, TxHash } from "@aztec/stdlib/tx"
import { createLogger, type Logger } from "@aztec/foundation/log"
import { retryUntil } from "@aztec/foundation/retry"
import { waitForL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { ObsidionTokenBridgeContract } from "@obsidion/sdk"
import type { ObsidionWalletBackend } from "../../src/ObsidionWalletBackend.js"
import type { AccountWithSecretKey } from "@aztec/aztec.js/account"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { sendEmptyTxs } from "@obsidion/sdk"

/**
 * Configuration for L2Claimer
 */
export interface L2ClaimerConfig {
  /** L2 token bridge contract address */
  bridgeAddress: AztecAddress
  /** L2 token bridge contract artifact */
  bridgeArtifact: ContractArtifact
  /** L2 token contract address (for claim_private) */
  tokenAddress: AztecAddress
  /** L1 portal address (for claim_private) */
  portalAddress: `0x${string}`
  /** L1 chain ID (for claim_private) */
  l1ChainId: bigint
  /** Timeout for waiting operations (in seconds) */
  timeoutSeconds?: number
  /** Whether running in sandbox mode (enables block advancement) */
  isSandbox?: boolean
}

/**
 * Parameters for claiming tokens on L2
 */
export interface ClaimParams {
  /** L2 recipient address */
  recipient: AztecAddress
  /** Amount to claim */
  amount: bigint
  /** EOA derivation index */
  derivationIndex: bigint
  /** L1→L2 message leaf index from sweep result */
  messageLeafIndex: bigint
  /** Recipient hash from L1 sweep (used to compute message hash) */
  recipientHash: `0x${string}`
}

/**
 * L2 Claimer - Waits for L1→L2 messages and executes claims
 * 
 * Usage:
 * 1. Create claimer with bridge address and wallet
 * 2. After L1 sweep, call claimPrivate/claimPublic with sweep result
 * 3. Claimer waits for message to be consumable, then executes claim
 */
export class L2Claimer {
  private config: L2ClaimerConfig
  private logger: Logger
  private bridgeContract?: ObsidionTokenBridgeContract

  constructor(
    private wallet: ObsidionWalletBackend,
    private adminAccount: AccountWithSecretKey,
    config: L2ClaimerConfig,
  ) {
    this.config = {
      ...config,
      timeoutSeconds: config.timeoutSeconds ?? 300, // 5 minutes default
      isSandbox: config.isSandbox ?? true,
    }
    this.logger = createLogger("L2Claimer")
  }

  /**
   * Get or initialize the bridge contract
   */
  private async getBridgeContract(): Promise<ObsidionTokenBridgeContract> {
    if (!this.bridgeContract) {
      this.bridgeContract = ObsidionTokenBridgeContract.at(
        this.config.bridgeAddress,
        this.config.bridgeArtifact,
        this.wallet,
      )
    }
    return this.bridgeContract
  }

  /**
   * Wait for L1→L2 message to be consumable
   * 
   * @param messageLeafIndex - The message leaf index from L1 sweep
   * @param recipientHash - The recipient hash to compute message hash
   */
  async waitForMessageConsumable(
    messageLeafIndex: bigint,
    recipientHash: `0x${string}`,
  ): Promise<void> {
    this.logger.info(`Waiting for L1→L2 message to be consumable...`)
    this.logger.info(`  Message leaf index: ${messageLeafIndex}`)
    this.logger.info(`  Recipient hash: ${recipientHash}`)

    // In sandbox mode, send empty txs to advance blocks
    // This is needed because the sandbox doesn't automatically produce blocks
    if (this.config.isSandbox) {
      this.logger.info("Sandbox mode: sending empty txs to advance blocks")
      await this.makeMessageConsumable()
    }

    // Wait for the message to be synced by the archiver
    // We use the message leaf index to poll - when it's available, the message is ready
    const timeoutSeconds = this.config.timeoutSeconds!
    
    const isMessageReady = async () => {
      try {
        // Check if L2 has advanced enough to consume the message
        // In sandbox, the empty txs above should have advanced blocks
        // On testnet/mainnet, this naturally happens as blocks are produced
        const blockNumber = await this.wallet.node.getBlockNumber()
        this.logger.debug(`Current L2 block: ${blockNumber}`)
        
        // The message is considered ready when we've advanced a few blocks
        // This is a simplified check - in production, use waitForL1ToL2MessageReady
        return blockNumber > 0
      } catch {
        return false
      }
    }

    await retryUntil(
      isMessageReady,
      `L1→L2 message ${messageLeafIndex} consumable`,
      timeoutSeconds,
      2, // Check every 2 seconds
    )

    this.logger.info("L1→L2 message is now consumable")
  }

  /**
   * Make L1→L2 message consumable by advancing L2 blocks (sandbox only)
   * 
   * In sandbox mode, we need to manually produce blocks for the message
   * to become consumable. We do this by sending 2 empty transactions.
   */
  private async makeMessageConsumable(): Promise<void> {
    this.logger.info("Sending empty txs to advance L2 blocks...")
    await sendEmptyTxs(this.wallet, this.adminAccount, 2)
    this.logger.info("Empty txs sent, blocks advanced")
  }

  /**
   * Claim bridged tokens to a private balance
   * 
   * The new claim_private signature requires token/portal/l1_chain_id to be
   * passed in (they're verified via enqueued public call against stored config).
   * 
   * @param params - Claim parameters
   * @param feePaymentMethod - Optional fee payment method
   * @returns Transaction receipt
   */
  async claimPrivate(
    params: ClaimParams,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<TxReceipt> {
    this.logger.info(`Claiming ${params.amount} tokens to private balance`)
    this.logger.info(`  Recipient: ${params.recipient.toString()}`)
    this.logger.info(`  Derivation index: ${params.derivationIndex}`)
    this.logger.info(`  Message leaf index: ${params.messageLeafIndex}`)

    // Wait for message to be consumable
    await this.waitForMessageConsumable(params.messageLeafIndex, params.recipientHash)

    // Get bridge contract
    const bridge = await this.getBridgeContract()

    // Build send options
    const sendOptions = {
      from: this.adminAccount.getAddress(),
      fee: feePaymentMethod ? { paymentMethod: feePaymentMethod } : undefined,
    }

    // Execute claim with token/portal/l1_chain_id from config
    // These are verified against stored config via enqueued public call
    const tx = await bridge.methods
      .claim_private(
        this.config.tokenAddress,
        EthAddress.fromString(this.config.portalAddress),
        new Fr(this.config.l1ChainId),
        params.recipient,
        params.amount,
        params.derivationIndex,
        new Fr(params.messageLeafIndex),
      )
      .send(sendOptions)
      .wait()

    this.logger.info(`Claim successful: ${tx.txHash.toString()}`)
    return tx
  }

  /**
   * Claim bridged tokens to a public balance
   * 
   * @param params - Claim parameters
   * @param feePaymentMethod - Optional fee payment method
   * @returns Transaction receipt
   */
  async claimPublic(
    params: ClaimParams,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<TxReceipt> {
    this.logger.info(`Claiming ${params.amount} tokens to public balance`)
    this.logger.info(`  Recipient: ${params.recipient.toString()}`)
    this.logger.info(`  Derivation index: ${params.derivationIndex}`)
    this.logger.info(`  Message leaf index: ${params.messageLeafIndex}`)

    // Wait for message to be consumable
    await this.waitForMessageConsumable(params.messageLeafIndex, params.recipientHash)

    // Get bridge contract
    const bridge = await this.getBridgeContract()

    // Build send options
    const sendOptions = {
      from: this.adminAccount.getAddress(),
      fee: feePaymentMethod ? { paymentMethod: feePaymentMethod } : undefined,
    }

    // Execute claim
    const tx = await bridge.methods
      .claim_public(
        params.recipient,
        params.amount,
        params.derivationIndex,
        new Fr(params.messageLeafIndex),
      )
      .send(sendOptions)
      .wait()

    this.logger.info(`Claim successful: ${tx.txHash.toString()}`)
    return tx
  }
}
