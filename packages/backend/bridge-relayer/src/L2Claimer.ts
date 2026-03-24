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
  /** L2 token contract address */
  tokenAddress: AztecAddress
  /** L1 portal address */
  portalAddress: `0x${string}`
  /** L1 chain ID */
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
  /** ECDH shared secret for stealth verification */
  sharedSecret: string
  /** Stealth tag */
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
      timeoutSeconds: config.timeoutSeconds ?? 300,
      isSandbox: config.isSandbox ?? true,
    }
    this.logger = createLogger("L2Claimer")
  }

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

  private async computeMessageHash(params: ClaimParams): Promise<Fr> {
    const nodeInfo = await this.wallet.node.getNodeInfo()
    const contentHash = computeClaimContentHash(params.recipientHash, params.amount)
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
      new Fr(params.messageLeafIndex),
    )
    return message.hash()
  }

  /**
   * Wait for L1→L2 message to be consumable.
   *
   * In sandbox mode, interleaves block advancement with readiness checks.
   */
  async waitForMessageConsumable(params: ClaimParams): Promise<void> {
    const messageHash = await this.computeMessageHash(params)
    console.log(`Waiting for L1→L2 message hash: ${messageHash.toString()}`)

    if (this.config.isSandbox) {
      const deadline = Date.now() + this.config.timeoutSeconds! * 1000
      while (Date.now() < deadline) {
        this.logger.info("Sandbox mode: sending empty txs to advance blocks")
        await sendEmptyTxs(this.wallet, this.adminAccount, 2)
        const ready = await isL1ToL2MessageReady(this.wallet.node, messageHash)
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
    })
  }

  /**
   * Claim bridged tokens to private balance via stealth claim
   */
  async claimPrivate(params: ClaimParams, feePaymentMethod?: FeePaymentMethod): Promise<TxReceipt> {
    this.logger.info(`Claiming ${params.amount} tokens to private balance`)
    this.logger.info(`  Recipient: ${params.recipient.toString()}`)
    this.logger.info(`  Message leaf index: ${params.messageLeafIndex}`)

    await this.waitForMessageConsumable(params)

    const bridge = await this.getBridgeContract()

    const sendOptions = {
      from: this.adminAccount.getAddress(),
      fee: feePaymentMethod ? { paymentMethod: feePaymentMethod } : undefined,
    }

    const result = await bridge.methods
      .claim_private(
        params.recipient,
        params.amount,
        new Fr(BigInt(params.sharedSecret)),
        new Fr(BigInt(params.stealthTag)),
        params.nonce,
        new Fr(params.messageLeafIndex),
      )
      .send(sendOptions)

    const receipt = (result as any).receipt ?? result
    this.logger.info(`Claim successful: ${receipt.txHash.toString()}`)
    return receipt
  }
}
