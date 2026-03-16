/**
 * L2 Claimer - Handles L2 claim operations for bridged tokens
 *
 * This module waits for L1→L2 messages to be consumable and then
 * executes the claim on L2 to mint tokens to the recipient.
 */

import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { TxReceipt } from "@aztec/stdlib/tx"
import { createLogger, type Logger } from "@aztec/foundation/log"

import {
  waitForL1ToL2MessageReady,
  isL1ToL2MessageReady,
  L1ToL2Message,
  L1Actor,
  L2Actor,
} from "@aztec/aztec.js/messaging"
import { computeClaimContentHash, CONSTANT_SECRET_HASH } from "@obsidion/l1-bridge"
import { ObsidionTokenBridgeContract } from "@obsidion/sdk"
import type { ObsidionWalletBackend } from "../../src/ObsidionWalletBackend.js"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { sendEmptyTxs } from "@obsidion/sdk"
import type { BaseAccount } from "@aztec/aztec.js/account"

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
 * Parameters for claiming stealth-deposited tokens on L2
 */
export interface StealthClaimParams {
  /** L2 recipient address */
  recipient: AztecAddress
  /** Amount to claim */
  amount: bigint
  /** ECDH shared secret (proves knowledge of stealth tag) */
  sharedSecret: string
  /** Stealth tag from L1 deposit */
  stealthTag: string
  /** Deposit nonce */
  nonce: bigint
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
 * 2. After L1 sweep, call claimStealthPaylink/claimStealthDirect/claimPublic with sweep result
 * 3. Claimer waits for message to be consumable, then executes claim
 */
export class L2Claimer {
  private config: L2ClaimerConfig
  private logger: Logger
  private bridgeContract?: ObsidionTokenBridgeContract

  constructor(
    private wallet: ObsidionWalletBackend,
    private adminAccount: BaseAccount,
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
   * Compute the L1→L2 message hash.
   * The Aztec protocol identifies messages by sha256ToField of the full message fields.
   */
  private async computeMessageHash(
    recipientHash: `0x${string}`,
    amount: bigint,
    messageLeafIndex: bigint,
  ): Promise<Fr> {
    const nodeInfo = await this.wallet.node.getNodeInfo()
    const contentHash = computeClaimContentHash(recipientHash, amount)
    const sender = new L1Actor(
      EthAddress.fromString(this.config.portalAddress),
      Number(this.config.l1ChainId),
    )
    const recipient = new L2Actor(this.config.bridgeAddress, nodeInfo.rollupVersion)
    const message = new L1ToL2Message(
      sender,
      recipient,
      new Fr(BigInt(contentHash)),
      new Fr(BigInt(CONSTANT_SECRET_HASH)),
      new Fr(messageLeafIndex),
    )
    return message.hash()
  }

  /**
   * Wait for L1→L2 message to be consumable.
   *
   * Computes the stealth recipient hash from the claim params, then polls
   * (sandbox) or awaits (production) the message readiness.
   */
  async waitForMessageConsumable(params: StealthClaimParams): Promise<void> {
    const recipientHash = computeStealthRecipientHash(
      this.config.portalAddress,
      params.stealthTag as `0x${string}`,
      params.nonce,
      this.config.l1ChainId,
    )
    const messageHash = await this.computeMessageHash(
      recipientHash,
      params.amount,
      params.messageLeafIndex,
    )
    console.log(`Waiting for L1→L2 message hash: ${messageHash.toString()}`)

    if (this.config.isSandbox) {
      const deadline = Date.now() + this.config.timeoutSeconds! * 1000
      while (Date.now() < deadline) {
        this.logger.info("Sandbox mode: sending empty txs to advance blocks")
        await sendEmptyTxs(this.wallet, this.adminAccount, 2)
        const ready = await isL1ToL2MessageReady(this.wallet.node, messageHash, {
          forPublicConsumption: false,
        })
        if (ready) {
          this.logger.info("L1→L2 message is now consumable")
          return
        }
        this.logger.debug("Message not yet consumable, advancing more blocks...")
      }
      throw new Error(
        `Timed out waiting for L1→L2 message ${messageHash.toString()} to become consumable`,
      )
    }

    await waitForL1ToL2MessageReady(this.wallet.node, messageHash, {
      timeoutSeconds: this.config.timeoutSeconds!,
      forPublicConsumption: false,
    })
  }

  // ===========================================================================
  // Shared helpers
  // ===========================================================================

  /**
   * Claim bridged tokens to a private balance
   *
   * @param params - Claim parameters
   * @param feePaymentMethod - Optional fee payment method
   * @returns Transaction receipt
   */
  async claimPrivate(params: ClaimParams, feePaymentMethod?: FeePaymentMethod): Promise<TxReceipt> {
    this.logger.info(`Claiming ${params.amount} tokens to private balance`)
    this.logger.info(`  Recipient: ${params.recipient.toString()}`)
    this.logger.info(`  Stealth tag: ${params.stealthTag}`)
    this.logger.info(`  Nonce: ${params.nonce}`)
    this.logger.info(`  Message leaf index: ${params.messageLeafIndex}`)

    await this.waitForMessageConsumable(params)

    const bridge = await this.getBridgeContract()
    const sendOptions = this.getSendOptions(feePaymentMethod)

    const tx = await bridge.methods
      .claim_private(
        params.recipient,
        params.amount,
        params.derivationIndex,
        new Fr(params.messageLeafIndex),
      )
      .send(sendOptions)

    this.logger.info(`Claim successful: ${tx.txHash.toString()}`)
    return tx
  }
}
