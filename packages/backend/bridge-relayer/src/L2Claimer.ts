/**
 * L2 Claimer - Handles L2 claim operations for bridged tokens
 *
 * This module waits for L1→L2 messages to be consumable and then
 * executes the claim on L2 to mint tokens to the recipient.
 */

import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { TxReceipt } from "@aztec/stdlib/tx"
import { GasSettings, GasFees } from "@aztec/stdlib/gas"
import { createLogger, type Logger } from "@aztec/foundation/log"

import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { Network, ObsidionTokenBridgeContract, PasswordFPCPaymentMethod } from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { sendEmptyTxs } from "@obsidion/sdk"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { withTimeout } from "./utils.js"
import { MAX_CLAIM_ATTEMPTS, PER_ATTEMPT_TIMEOUT_MS, MIN_FEE_FLOOR } from "./constants.js"
import type { Address, Hex } from "viem"
import { classifyClaimError, NullifierConflictError, ClaimTimeoutError } from "./errors.js"
import type { PasswordFpcSource } from "../../src/fpc/resolvePasswordFpc.js"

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
  /** Timeout for waiting operations (in seconds) */
  timeoutSeconds?: number
  /** Network type */
  network: Network
  /** Fee payment method (sandbox only — testnet+ pays via the PasswordFPC, see `passwordFpc`) */
  feePaymentMethod?: FeePaymentMethod
  /**
   * PasswordFPC source for testnet+ fee payment. The payment method is rebuilt **per claim
   * attempt** with the attempt's escalated gas (the method embeds gasSettings → derives the
   * in-circuit max_fee from them). Absent on testnet+ → claims fail closed (no SponsorFPC fallback).
   */
  passwordFpc?: PasswordFpcSource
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
  sharedSecret: Hex
  /** Stealth tag */
  stealthTag: Hex
  /** Deposit nonce */
  nonce: bigint
  /** L1→L2 message leaf index from sweep result */
  messageLeafIndex: bigint
  /**
   * Message hash as emitted by the L1 portal (`DepositToAztec.key`). This is
   * the same value the Aztec Inbox indexes the message by — used to poll
   * `isL1ToL2MessageReady` without recomputing the hash off-chain.
   */
  messageHash: Hex
  /**
   * Recipient hash from L1 sweep. No longer used for any cryptographic
   * computation — `messageHash` is read from L1 directly. Kept on the params
   * object as advisory metadata (logging, audits, future drift checks).
   */
  recipientHash: Hex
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
      network: config.network,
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

  /**
   * Wait for L1→L2 message to be consumable.
   *
   * The hash comes directly from the L1 portal's `DepositToAztec.key` event
   * field (captured by SweepManager and threaded through ClaimParams) — the
   * Aztec Inbox indexes messages by this exact value, so reading from L1 is
   * both authoritative and cheaper than recomputing the hash off-chain.
   *
   * In sandbox mode, interleaves block advancement with readiness checks.
   */
  async waitForMessageConsumable(params: ClaimParams): Promise<void> {
    const messageHash = Fr.fromString(params.messageHash)
    this.logger.info(`Waiting for L1→L2 message hash: ${messageHash.toString()}`)

    if (this.config.network === Network.SANDBOX) {
      const deadline = Date.now() + this.config.timeoutSeconds! * 1000
      while (Date.now() < deadline) {
        this.logger.info("Sandbox mode: sending empty txs to advance blocks")
        await sendEmptyTxs(this.wallet, this.adminAccount, 2, this.config.feePaymentMethod)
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
    await this.waitForMessageConsumable(params)

    const bridge = await this.getBridgeContract()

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

    // Fail closed once, before any attempt: on testnet+ we pay via the PasswordFPC and must never
    // fall back to the drainable SponsorFPC. Throwing here (not inside the loop) surfaces a
    // misconfiguration as itself, rather than masked as "Claim failed after N attempts".
    const passwordFpc =
      this.config.network === Network.SANDBOX ? undefined : this.config.passwordFpc
    if (this.config.network !== Network.SANDBOX && !passwordFpc) {
      throw new Error(
        "L2Claimer: PasswordFPC not configured (FPC_PASSWORD / passwordFPC address missing) — refusing to claim on testnet+",
      )
    }

    for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt++) {
      // Fetch fresh fees each attempt — they may have changed
      const minFees = await this.wallet.node.getCurrentMinFees()

      // Apply fee floor (never submit with fee=0) + exponential escalation per retry
      const multiplier = 2 ** attempt
      const bumpedFees = new GasFees(
        BigInt(Math.max(Number(minFees.feePerDaGas), Number(MIN_FEE_FLOOR))) * BigInt(multiplier),
        BigInt(Math.max(Number(minFees.feePerL2Gas), Number(MIN_FEE_FLOOR))) * BigInt(multiplier),
      )
      const gasSettings = GasSettings.fallback({ maxFeesPerGas: bumpedFees })

      // Fee method, resolved per attempt so the embedded max_fee tracks the escalated gas.
      // testnet+: rebuild the PasswordFPC method with THIS attempt's gasSettings (so the in-circuit
      // max_fee == sendOptions fee limit); sandbox: keep the existing sponsored/default behavior.
      const paymentMethod: FeePaymentMethod | undefined = passwordFpc
        ? new PasswordFPCPaymentMethod(passwordFpc.password, passwordFpc.address, gasSettings)
        : feePaymentMethod

      const sendOptions = {
        from: this.adminAccount.getAddress(),
        fee: paymentMethod ? { paymentMethod, gasSettings } : { gasSettings },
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
        const classified = classifyClaimError(err, attempt + 1, PER_ATTEMPT_TIMEOUT_MS)
        const isRetryable =
          classified instanceof NullifierConflictError || classified instanceof ClaimTimeoutError

        if (isRetryable && attempt < MAX_CLAIM_ATTEMPTS - 1) {
          this.logger.warn(
            `Claim attempt ${attempt + 1} failed: ${
              classified instanceof NullifierConflictError ? "nullifier conflict" : "timeout"
            }. ` + `Retrying with ${2 ** (attempt + 1)}x fee...`,
          )
          continue
        }

        const msg = err instanceof Error ? err.message : String(err)
        this.logger.error(`Claim failed after ${attempt + 1} attempts: ${msg}`)
        throw err
      }
    }

    // Unreachable, but satisfies TypeScript
    throw new Error("Claim failed: exhausted all attempts")
  }
}
