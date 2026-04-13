/**
 * L2 Claimer - Handles L2 claim operations for bridged tokens
 *
 * This module waits for L1→L2 messages to be consumable and then
 * executes the claim on L2 to mint tokens to the recipient.
 */

import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { TxReceipt } from "@aztec/stdlib/tx"
import { GasSettings, GasFees } from "@aztec/stdlib/gas"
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
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { sendEmptyTxs } from "@obsidion/sdk"
import type { BaseAccount } from "@aztec/aztec.js/account"

/** Maximum number of send attempts with fee escalation before giving up. */
const MAX_CLAIM_ATTEMPTS = 3

/** Per-attempt timeout for the claim_private send (5 minutes). */
const PER_ATTEMPT_TIMEOUT_MS = 5 * 60 * 1000

/** Minimum fee per gas — ensures we never submit with fee=0. */
const MIN_FEE_FLOOR = 1n

/**
 * Wrap a promise with a hard timeout that rejects with a labeled error.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  }) as Promise<T>
}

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
  /** Custom fee payment method (e.g. custom SponsorFPC) for sandbox empty txs */
  feePaymentMethod?: FeePaymentMethod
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
    private relayerAccount: BaseAccount,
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

    this.logger.info(`Message hash inputs:`)
    this.logger.info(`  portalAddress: ${this.config.portalAddress}`)
    this.logger.info(`  l1ChainId: ${this.config.l1ChainId}`)
    this.logger.info(`  bridgeAddress: ${this.config.bridgeAddress.toString()}`)
    this.logger.info(`  rollupVersion: ${nodeInfo.rollupVersion}`)
    this.logger.info(`  contentHash: ${contentHash}`)
    this.logger.info(`  recipientHash: ${params.recipientHash}`)
    this.logger.info(`  amount: ${params.amount}`)
    this.logger.info(`  CONSTANT_SECRET_HASH: ${CONSTANT_SECRET_HASH}`)
    this.logger.info(`  messageLeafIndex: ${params.messageLeafIndex}`)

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
        await sendEmptyTxs(this.wallet, this.relayerAccount, 2, this.config.feePaymentMethod)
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

    // await waitForL1ToL2MessageReady(this.wallet.node, messageHash, {
    //   timeoutSeconds: this.config.timeoutSeconds!,
    // })

    const deadline = Date.now() + this.config.timeoutSeconds! * 1000
    let attempt = 0
    while (Date.now() < deadline) {
      attempt++
      const ready = await isL1ToL2MessageReady(this.wallet.node, messageHash)
      if (ready) {
        this.logger.info(`L1→L2 message consumable after ${attempt} attempts`)
        return
      }
      this.logger.info(
        `Waiting for L1→L2 message... (attempt ${attempt}, ${Math.round(
          (deadline - Date.now()) / 1000,
        )}s remaining)`,
      )
      await new Promise((r) => setTimeout(r, 10000))
    }
    throw new Error(`Timed out waiting for L1→L2 message ${messageHash.toString()}`)
  }

  /**
   * Claim bridged tokens to private balance via stealth claim.
   *
   * Retries up to MAX_CLAIM_ATTEMPTS times with exponential fee escalation
   * on nullifier conflicts (mempool already has a competing tx) or timeouts
   * (tx submitted but not included within PER_ATTEMPT_TIMEOUT_MS).
   */
  async claimPrivate(params: ClaimParams, feePaymentMethod?: FeePaymentMethod): Promise<TxReceipt> {
    this.logger.info(`Claiming ${params.amount} tokens to private balance`)
    this.logger.info(`  Recipient: ${params.recipient.toString()}`)
    this.logger.info(`  Message leaf index: ${params.messageLeafIndex}`)

    await this.waitForMessageConsumable(params)

    this.logger.info(`Message ready — preparing claim_private tx...`)
    const bridge = await this.getBridgeContract()
    this.logger.info(`  Bridge contract: ${bridge.address.toString()}`)
    this.logger.info(`  Relayer account: ${this.relayerAccount.getAddress().toString()}`)

    // Convert secp256k1-derived values to BN254 field elements using fromBufferReduce
    // (these 256-bit values may exceed the BN254 field modulus)
    const sharedSecretBigInt = BigInt(params.sharedSecret)
    const stealthTagBigInt = BigInt(params.stealthTag)
    const sharedSecretFr = Fr.fromBufferReduce(
      Buffer.from(sharedSecretBigInt.toString(16).padStart(64, "0"), "hex"),
    )
    const stealthTagFr = Fr.fromBufferReduce(
      Buffer.from(stealthTagBigInt.toString(16).padStart(64, "0"), "hex"),
    )

    this.logger.info(
      `  Sending claim_private(recipient=${params.recipient}, amount=${params.amount}, nonce=${params.nonce}, leafIndex=${params.messageLeafIndex})...`,
    )
    this.logger.info(`  sharedSecret: ${params.sharedSecret} -> Fr: ${sharedSecretFr.toString()}`)
    this.logger.info(`  stealthTag: ${params.stealthTag} -> Fr: ${stealthTagFr.toString()}`)

    for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt++) {
      // Fetch fresh fees each attempt — they may have changed
      const minFees = await this.wallet.node.getCurrentMinFees()

      // Apply fee floor (never submit with fee=0) + exponential escalation per retry
      const multiplier = 2 ** attempt
      const bumpedFees = new GasFees(
        BigInt(Math.max(Number(minFees.feePerDaGas), Number(MIN_FEE_FLOOR))) * BigInt(multiplier),
        BigInt(Math.max(Number(minFees.feePerL2Gas), Number(MIN_FEE_FLOOR))) * BigInt(multiplier),
      )
      const gasSettings = GasSettings.default({ maxFeesPerGas: bumpedFees })

      const sendOptions = {
        from: this.relayerAccount.getAddress(),
        fee: feePaymentMethod
          ? { paymentMethod: feePaymentMethod, gasSettings }
          : { gasSettings },
      }

      this.logger.info(
        `Claim attempt ${attempt + 1}/${MAX_CLAIM_ATTEMPTS} ` +
          `(fee: DA=${bumpedFees.feePerDaGas}, L2=${bumpedFees.feePerL2Gas})`,
      )

      try {
        const { receipt } = await withTimeout(
          bridge.methods
            .claim_private(
              params.recipient,
              params.amount,
              sharedSecretFr,
              stealthTagFr,
              params.nonce,
              new Fr(params.messageLeafIndex),
            )
            .send(sendOptions),
          PER_ATTEMPT_TIMEOUT_MS,
          `claim_private attempt ${attempt + 1}`,
        )

        this.logger.info(`Claim successful: ${receipt.txHash.toString()}`)
        return receipt
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const isNullifierConflict = msg.includes("Nullifier conflict")
        const isTimeout = msg.includes("timed out")

        if ((isNullifierConflict || isTimeout) && attempt < MAX_CLAIM_ATTEMPTS - 1) {
          this.logger.warn(
            `Claim attempt ${attempt + 1} failed: ${isNullifierConflict ? "nullifier conflict" : "timeout"}. ` +
              `Retrying with ${2 ** (attempt + 1)}x fee...`,
          )
          continue
        }

        this.logger.error(`Claim failed after ${attempt + 1} attempts: ${msg}`)
        throw err
      }
    }

    // Unreachable, but satisfies TypeScript
    throw new Error("Claim failed: exhausted all attempts")
  }
}
