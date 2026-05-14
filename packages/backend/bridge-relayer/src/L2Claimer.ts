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

import { isL1ToL2MessageReady, L1ToL2Message, L1Actor, L2Actor } from "@aztec/aztec.js/messaging"
import { sha256ToField } from "@aztec/foundation/crypto/sha256"
import { Capsule } from "@aztec/stdlib/tx"
import { computeClaimContentHash, CONSTANT_SECRET_HASH } from "@obsidion/l1-bridge"
import { Network, AssertedTokenContract } from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { sendEmptyTxs } from "@obsidion/sdk"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { withTimeout } from "./utils.js"
import { MAX_CLAIM_ATTEMPTS, PER_ATTEMPT_TIMEOUT_MS, MIN_FEE_FLOOR } from "./constants.js"
import type { Address, Hex } from "viem"
import { classifyClaimError, NullifierConflictError, ClaimTimeoutError } from "./errors.js"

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
  portalAddress: Address
  /** L1 chain ID */
  l1ChainId: bigint
  /** Timeout for waiting operations (in seconds) */
  timeoutSeconds?: number
  /** Network type */
  network: Network
  /** Fee payment method */
  feePaymentMethod?: FeePaymentMethod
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
  /** Recipient hash from L1 sweep (used to compute message hash) */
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

    // Convert secp256k1-derived shared secret to a BN254 field element. The
    // 256-bit value may exceed the field modulus, so we reduce. The bridge's
    // `claim` recomputes the stealth tag internally from
    // `(shared_secret, recipient)`.
    const sharedSecretBigInt = BigInt(params.sharedSecret)
    const sharedSecretFr = Fr.fromBufferReduce(
      Buffer.from(sharedSecretBigInt.toString(16).padStart(64, "0"), "hex"),
    )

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

      const sendOptions = {
        from: this.adminAccount.getAddress(),
        fee: feePaymentMethod ? { paymentMethod: feePaymentMethod, gasSettings } : { gasSettings },
      }

      this.logger.info(
        `Claim attempt ${attempt + 1}/${MAX_CLAIM_ATTEMPTS} ` +
          `(fee: DA=${bumpedFees.feePerDaGas}, L2=${bumpedFees.feePerL2Gas})`,
      )

      try {
        // AssertedTokenContract.claim creates an AssertedNote, which calls
        // `next_randomness` → `capsules::load(SEED_CAPSULE_SLOT).unwrap()`.
        // Without a seed capsule the simulation panics with
        // `assert(self._is_some)`. Attach a fresh random seed per attempt;
        // strict-mode + signature capsules stay omitted (the contract falls
        // back to a zero Schnorr signature in non-strict mode, which is
        // fine for the deposit→claim flow until Phase 4 TEE attestation
        // lands).
        const SEED_CAPSULE_SLOT = sha256ToField([Buffer.from("ASSERTED_TOKEN::RANDOMNESS_SEED")])
        const seedCapsule = new Capsule(this.config.bridgeAddress, SEED_CAPSULE_SLOT, [Fr.random()])

        const { receipt } = await withTimeout(
          bridge.methods
            .claim(
              params.recipient,
              params.amount,
              sharedSecretFr,
              new Fr(params.messageLeafIndex),
            )
            .with({ capsules: [seedCapsule] })
            .send(sendOptions),
          PER_ATTEMPT_TIMEOUT_MS,
          `claim attempt ${attempt + 1}`,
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
