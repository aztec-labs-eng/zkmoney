/**
 * L2 Claimer — retired.
 *
 * Relayer-side L2 claim is no longer performed: the explicit `asserted_token.claim` entrypoint was
 * removed upstream in favor of wallet-side lazy-claim (a deposit is absorbed when the recipient next
 * transacts). `claimPrivate` is kept as a fail-closed stub so its callers still type-check, until the
 * bridge-relayer is removed under Track 2.
 */

import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { TxReceipt } from "@aztec/stdlib/tx"
import { createLogger, type Logger } from "@aztec/foundation/log"

import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { Network, AssertedTokenContract } from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { sendEmptyTxs } from "@obsidion/sdk"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { Hex } from "viem"
import type { ITEESigner } from "./tee/index.js"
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
 * Parameters for claiming tokens on L2.
 *
 * The bridge's `claim(recipient, amount, shared_secret, message_leaf_index)`
 * recomputes the stealth tag internally from `(shared_secret, recipient)`,
 * so `stealthTag` and `nonce` are not threaded through the call.
 */
export interface ClaimParams {
  /** L2 recipient address */
  recipient: AztecAddress
  /** Amount to claim */
  amount: bigint
  /** ECDH shared secret for stealth verification */
  sharedSecret: Hex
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
  private bridgeContract?: AssertedTokenContract

  constructor(
    private wallet: ObsidionWalletBackend,
    private adminAccount: BaseAccount,
    private teeSigner: ITEESigner,
    config: L2ClaimerConfig,
  ) {
    this.config = {
      ...config,
      timeoutSeconds: config.timeoutSeconds ?? 300,
      network: config.network,
    }
    this.logger = createLogger("L2Claimer")
  }

  private async getBridgeContract(): Promise<AssertedTokenContract> {
    if (!this.bridgeContract) {
      this.bridgeContract = AssertedTokenContract.at(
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
   * Retired: relayer-side L2 claim no longer exists (claiming is wallet-side lazy-claim). Throws
   * immediately; the signature is retained so `claimOnL2` and other callers keep type-checking.
   */
  async claimPrivate(_params: ClaimParams, _feePaymentMethod?: FeePaymentMethod): Promise<TxReceipt> {
    throw new Error(
      "[L2Claimer] relayer-side L2 claim is retired: asserted_token.claim was removed upstream in " +
        "favor of wallet-side lazy-claim. The relayer no longer claims on L2.",
    )
  }
}
