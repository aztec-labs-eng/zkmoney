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
import type { FieldLike } from "@aztec/aztec.js/abi"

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
  /** Sender hash from L1 sweep (used to compute message hash) */
  senderHash: FieldLike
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
   * Compute the L1→L2 message hash from claim parameters.
   * The Aztec protocol identifies messages by sha256ToField of the full message fields.
   */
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
    const fields = message.toFields()
    const rawBytes = Buffer.concat(fields.map((f) => f.toBuffer()))
    const hash = message.hash()
    return hash
  }

  /**
   * Wait for L1→L2 message to be consumable
   *
   * In sandbox mode, interleaves block advancement with readiness checks —
   * sends a batch of empty txs, checks if the message is ready, repeats until
   * ready or timeout.
   *
   * @param params - Claim parameters (used to compute the real message hash)
   */
  async waitForMessageConsumable(params: ClaimParams): Promise<void> {
    const messageHash = await this.computeMessageHash(params)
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
    commitment: FieldLike,
    fromClaimable: bigint,
    untilClaimable: bigint,
    registryAddress: AztecAddress,
    senderHash: FieldLike,
    paylinkType: string = "l1SendToEmail",
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<TxReceipt> {
    console.log("\n" + "=".repeat(60))
    console.log("[claimPrivate] Starting L2 claim")
    console.log("=".repeat(60))
    console.log("[claimPrivate] Params:")
    console.log(`  recipient:        ${params.recipient.toString()}`)
    console.log(`  amount:           ${params.amount}`)
    console.log(`  derivationIndex:  ${params.derivationIndex}`)
    console.log(`  messageLeafIndex: ${params.messageLeafIndex}`)
    console.log(`  recipientHash:    ${params.recipientHash}`)
    console.log("[claimPrivate] Config:")
    console.log(`  bridgeAddress:    ${this.config.bridgeAddress.toString()}`)
    console.log(`  tokenAddress:     ${this.config.tokenAddress.toString()}`)
    console.log(`  portalAddress:    ${this.config.portalAddress}`)
    console.log(`  l1ChainId:        ${this.config.l1ChainId}`)
    console.log("[claimPrivate] Extra args:")
    console.log(`  commitment:       ${commitment}`)
    console.log(`  fromClaimable:    ${fromClaimable}`)
    console.log(`  untilClaimable:   ${untilClaimable}`)
    console.log(`  registryAddress:  ${registryAddress.toString()}`)

    // Wait for message to be consumable
    await this.waitForMessageConsumable(params)

    // Get bridge contract
    console.log("[claimPrivate] Getting bridge contract...")
    const bridge = await this.getBridgeContract()
    console.log(`[claimPrivate] Bridge contract at: ${bridge.address.toString()}`)

    // Build send options
    const sendOptions = {
      from: this.adminAccount.getAddress(),
      fee: feePaymentMethod ? { paymentMethod: feePaymentMethod } : undefined,
    }
    console.log(`[claimPrivate] Sender (admin): ${this.adminAccount.getAddress().toString()}`)

    console.log("[claimPrivate] Building claim interaction...")
    const isTwitter = paylinkType === "l1TwitterTLS"
    // NOTE: claim_private_email / claim_private_twitter are available after artifact regeneration.
    // Using type assertion until the TypeScript artifact wrapper is updated.
    const methods = bridge.methods as any
    const interaction = isTwitter
      ? methods.claim_private_twitter(
          this.config.tokenAddress,
          EthAddress.fromString(this.config.portalAddress),
          new Fr(this.config.l1ChainId),
          params.recipient,
          params.amount,
          params.derivationIndex,
          new Fr(params.messageLeafIndex),
          commitment,
          fromClaimable,
          untilClaimable,
          senderHash,
        )
      : methods.claim_private_email(
          this.config.tokenAddress,
          EthAddress.fromString(this.config.portalAddress),
          new Fr(this.config.l1ChainId),
          params.recipient,
          params.amount,
          params.derivationIndex,
          new Fr(params.messageLeafIndex),
          commitment,
          fromClaimable,
          untilClaimable,
          registryAddress,
          senderHash,
        )

    console.log("[claimPrivate] Sending transaction...")
    try {
      const tx = await interaction.send(sendOptions)
      console.log(`[claimPrivate] Transaction sent: ${tx.txHash.toString()}`)
      console.log("[claimPrivate] Waiting for receipt...")
      this.logger.info(`Claim successful: ${tx.txHash.toString()}`)
      return tx
    } catch (err) {
      console.error("[claimPrivate] Transaction FAILED:")
      console.error(err)
      throw err
    }
  }

  /**
   * Claim bridged tokens to a public balance
   *
   * @param params - Claim parameters
   * @param feePaymentMethod - Optional fee payment method
   * @returns Transaction receipt
   */
  async claimPublic(params: ClaimParams, feePaymentMethod?: FeePaymentMethod): Promise<TxReceipt> {
    this.logger.info(`Claiming ${params.amount} tokens to public balance`)
    this.logger.info(`  Recipient: ${params.recipient.toString()}`)
    this.logger.info(`  Derivation index: ${params.derivationIndex}`)
    this.logger.info(`  Message leaf index: ${params.messageLeafIndex}`)

    // Wait for message to be consumable
    await this.waitForMessageConsumable(params)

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

    this.logger.info(`Claim successful: ${tx.txHash.toString()}`)
    return tx
  }
}
