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
import {
  computeClaimContentHash,
  computeStealthRecipientHash,
  CONSTANT_SECRET_HASH,
} from "@obsidion/l1-bridge"
import { ObsidionTokenBridgeContract, type ContractName } from "@obsidion/sdk"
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
}

/**
 * Paylink-specific parameters (constructor args for the paylink contract).
 * Separated from claim params because they are NOT part of the claim itself.
 */
export interface PaylinkParams {
  commitment: FieldLike
  fromClaimable: bigint
  untilClaimable: bigint
  registryAddress: AztecAddress
  senderHash: FieldLike
  paylinkType: ContractName
}

/**
 * L2 Claimer - Waits for L1→L2 messages and executes claims
 *
 * Usage:
 * 1. Create claimer with bridge address and wallet
 * 2. After L1 sweep, call claimPrivatePaylink/claimStealthPaylink/claimStealthDirect/claimPublic with sweep result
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

  // ===========================================================================
  // Shared helpers
  // ===========================================================================

  /**
   * Build send options for a transaction
   */
  private getSendOptions(feePaymentMethod?: FeePaymentMethod) {
    return {
      from: this.adminAccount.getAddress(),
      fee: feePaymentMethod ? { paymentMethod: feePaymentMethod } : undefined,
    }
  }

  /**
   * Wait for a stealth L1→L2 message to become consumable.
   *
   * Computes the stealth recipient hash, builds a fake ClaimParams, and
   * delegates to waitForMessageConsumable.
   */
  private async waitForStealthMessageConsumable(
    params: StealthClaimParams,
    senderHash?: FieldLike,
  ): Promise<void> {
    const stealthRecipientHash = computeStealthRecipientHash(
      this.config.portalAddress,
      params.stealthTag as `0x${string}`,
      params.nonce,
      this.config.l1ChainId,
    )

    const waitParams: ClaimParams = {
      recipient: params.recipient,
      amount: params.amount,
      derivationIndex: 0n, // unused for stealth
      messageLeafIndex: params.messageLeafIndex,
      recipientHash: stealthRecipientHash as `0x${string}`,
      senderHash: senderHash ?? Fr.ZERO,
    }
    await this.waitForMessageConsumable(waitParams)
  }

  /**
   * Build the common args tuple shared by all stealth claim methods:
   * [token, portal, chainId, recipient, amount, sharedSecret, stealthTag, nonce, messageLeafIndex]
   */
  private buildStealthCommonArgs(params: StealthClaimParams) {
    return [
      this.config.tokenAddress,
      EthAddress.fromString(this.config.portalAddress),
      new Fr(this.config.l1ChainId),
      params.recipient,
      params.amount,
      Fr.fromBufferReduce(
        Buffer.from(BigInt(params.sharedSecret).toString(16).padStart(64, "0"), "hex"),
      ),
      Fr.fromBufferReduce(
        Buffer.from(BigInt(params.stealthTag).toString(16).padStart(64, "0"), "hex"),
      ),
      params.nonce,
      new Fr(params.messageLeafIndex),
    ] as const
  }

  // ===========================================================================
  // Claim methods
  // ===========================================================================

  /**
   * Claim bridged tokens via EIP-7702 flow + initialize a paylink contract.
   *
   * Routes to claim_private_email or claim_private_twitter on the Noir contract.
   *
   * @param params - EIP-7702 claim parameters
   * @param paylink - Paylink constructor args
   * @param feePaymentMethod - Optional fee payment method
   * @returns Transaction receipt
   */
  async claimPrivatePaylink(
    params: ClaimParams,
    paylink: PaylinkParams,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<TxReceipt> {
    console.log("\n" + "=".repeat(60))
    console.log("[claimPrivatePaylink] Starting L2 claim")
    console.log("=".repeat(60))
    console.log("[claimPrivatePaylink] Params:")
    console.log(`  recipient:        ${params.recipient.toString()}`)
    console.log(`  amount:           ${params.amount}`)
    console.log(`  derivationIndex:  ${params.derivationIndex}`)
    console.log(`  messageLeafIndex: ${params.messageLeafIndex}`)
    console.log(`  recipientHash:    ${params.recipientHash}`)
    console.log("[claimPrivatePaylink] Config:")
    console.log(`  bridgeAddress:    ${this.config.bridgeAddress.toString()}`)
    console.log(`  tokenAddress:     ${this.config.tokenAddress.toString()}`)
    console.log(`  portalAddress:    ${this.config.portalAddress}`)
    console.log(`  l1ChainId:        ${this.config.l1ChainId}`)
    console.log("[claimPrivatePaylink] Paylink args:")
    console.log(`  commitment:       ${paylink.commitment}`)
    console.log(`  fromClaimable:    ${paylink.fromClaimable}`)
    console.log(`  untilClaimable:   ${paylink.untilClaimable}`)
    console.log(`  registryAddress:  ${paylink.registryAddress.toString()}`)
    console.log(`  paylinkType:      ${paylink.paylinkType}`)

    // Wait for message to be consumable
    await this.waitForMessageConsumable(params)

    // Get bridge contract
    console.log("[claimPrivatePaylink] Getting bridge contract...")
    const bridge = await this.getBridgeContract()
    console.log(`[claimPrivatePaylink] Bridge contract at: ${bridge.address.toString()}`)

    const sendOptions = this.getSendOptions(feePaymentMethod)
    console.log(
      `[claimPrivatePaylink] Sender (admin): ${this.adminAccount.getAddress().toString()}`,
    )

    // Route to correct claim function based on paylink type
    console.log(
      `[claimPrivatePaylink] Building claim_private_${
        paylink.paylinkType === "l1TwitterTLS" ? "twitter" : "email"
      } interaction...`,
    )

    const commonArgs = [
      this.config.tokenAddress,
      EthAddress.fromString(this.config.portalAddress),
      new Fr(this.config.l1ChainId),
      params.recipient,
      params.amount,
      params.derivationIndex,
      new Fr(params.messageLeafIndex),
      paylink.commitment,
      paylink.fromClaimable,
      paylink.untilClaimable,
    ] as const

    const interaction =
      paylink.paylinkType === "l1TwitterTLS"
        ? bridge.methods.claim_private_twitter(...commonArgs, paylink.senderHash)
        : bridge.methods.claim_private_email(
            ...commonArgs,
            paylink.registryAddress,
            paylink.senderHash,
          )

    console.log("[claimPrivatePaylink] Sending transaction...")
    try {
      const tx = await interaction.send(sendOptions)
      console.log(`[claimPrivatePaylink] Transaction sent: ${tx.txHash.toString()}`)
      console.log("[claimPrivatePaylink] Waiting for receipt...")
      this.logger.info(`Claim successful: ${tx.txHash.toString()}`)
      return tx
    } catch (err) {
      console.error("[claimPrivatePaylink] Transaction FAILED:")
      console.error(err)
      throw err
    }
  }

  /**
   * Claim stealth-deposited tokens + initialize a paylink contract.
   *
   * Routes to claim_private_stealth_email or claim_private_stealth_twitter.
   *
   * @param params - Stealth claim parameters
   * @param paylink - Paylink constructor args
   * @param feePaymentMethod - Optional fee payment method
   * @returns Transaction receipt
   */
  async claimStealthPaylink(
    params: StealthClaimParams,
    paylink: PaylinkParams,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<TxReceipt> {
    console.log("\n" + "=".repeat(60))
    console.log("[claimStealthPaylink] Starting L2 stealth paylink claim")
    console.log("=".repeat(60))
    console.log(`  recipient:        ${params.recipient.toString()}`)
    console.log(`  amount:           ${params.amount}`)
    console.log(`  stealthTag:       ${params.stealthTag}`)
    console.log(`  nonce:            ${params.nonce}`)
    console.log(`  paylinkType:      ${paylink.paylinkType}`)

    await this.waitForStealthMessageConsumable(params, paylink.senderHash)

    const bridge = await this.getBridgeContract()
    const sendOptions = this.getSendOptions(feePaymentMethod)

    const stealthArgs = this.buildStealthCommonArgs(params)
    const fullArgs = [
      ...stealthArgs,
      paylink.commitment,
      paylink.fromClaimable,
      paylink.untilClaimable,
    ] as const

    console.log(
      `[claimStealthPaylink] Building claim_private_stealth_${
        paylink.paylinkType === "l1TwitterTLS" ? "twitter" : "email"
      } interaction...`,
    )

    const interaction =
      paylink.paylinkType === "l1TwitterTLS"
        ? bridge.methods.claim_private_stealth_twitter(...fullArgs, paylink.senderHash)
        : bridge.methods.claim_private_stealth_email(
            ...fullArgs,
            paylink.registryAddress,
            paylink.senderHash,
          )

    console.log("[claimStealthPaylink] Sending transaction...")
    try {
      const tx = await interaction.send(sendOptions)
      console.log(`[claimStealthPaylink] Transaction sent: ${tx.txHash.toString()}`)
      this.logger.info(`Stealth paylink claim successful: ${tx.txHash.toString()}`)
      return tx
    } catch (err) {
      console.error("[claimStealthPaylink] Transaction FAILED:", err)
      throw err
    }
  }

  /**
   * Claim stealth-deposited tokens directly (no paylink).
   *
   * Used for ENS gateway deposits where the recipient is a normal L2 address.
   * Calls claim_private_stealth_direct which only runs _consume_and_mint_stealth.
   *
   * @param params - Stealth claim parameters
   * @param feePaymentMethod - Optional fee payment method
   * @returns Transaction receipt
   */
  async claimStealthDirect(
    params: StealthClaimParams,
    feePaymentMethod?: FeePaymentMethod,
  ): Promise<TxReceipt> {
    console.log("\n" + "=".repeat(60))
    console.log("[claimStealthDirect] Starting L2 direct stealth claim")
    console.log("=".repeat(60))
    console.log(`  recipient:        ${params.recipient.toString()}`)
    console.log(`  amount:           ${params.amount}`)
    console.log(`  stealthTag:       ${params.stealthTag}`)
    console.log(`  nonce:            ${params.nonce}`)

    await this.waitForStealthMessageConsumable(params)

    const bridge = await this.getBridgeContract()
    const sendOptions = this.getSendOptions(feePaymentMethod)

    const interaction = bridge.methods.claim_private_stealth_direct(
      ...this.buildStealthCommonArgs(params),
    )

    console.log("[claimStealthDirect] Sending transaction...")
    try {
      const tx = await interaction.send(sendOptions)
      console.log(`[claimStealthDirect] Transaction sent: ${tx.txHash.toString()}`)
      this.logger.info(`Direct stealth claim successful: ${tx.txHash.toString()}`)
      return tx
    } catch (err) {
      console.error("[claimStealthDirect] Transaction FAILED:", err)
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
