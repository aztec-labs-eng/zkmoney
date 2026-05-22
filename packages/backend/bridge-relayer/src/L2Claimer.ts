/**
 * L2 Claimer - Handles L2 claim operations for bridged tokens
 *
 * This module waits for L1→L2 messages to be consumable and then
 * executes the claim on L2 to mint tokens to the recipient.
 *
 * The claim path runs through `@oxide/oxide-client/l2_operations.js::submit()`,
 * which:
 *   1. Simulates the claim with only a seed capsule to collect offchain effects.
 *   2. Builds a `TokenOperation` (claim has empty `spentNotes`, one `createdNote`,
 *      one `DepositClaim` with inbox membership witness).
 *   3. Asks the TEE signer to sign the created note's siloed hash.
 *   4. Resubmits with all capsules: seed, strict-mode, per-note signature, and
 *      the four DA capsules (`TEE_NOTES`, `TEE_REQUIRED_NULLIFIERS`, `TEE_METADATA`,
 *      `TEE_EXIT_MESSAGE_HASHES`) attached to `publish_da()`.
 * Without this orchestration the PXE silently drops the freshly-minted note
 * during discovery (validation.nr's 7 predicates AND-fail).
 */

import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { GasSettings } from "@aztec/stdlib/gas"
import { TxReceipt } from "@aztec/stdlib/tx"
import { createLogger, type Logger } from "@aztec/foundation/log"

import { isL1ToL2MessageReady, L1ToL2Message, L1Actor, L2Actor } from "@aztec/aztec.js/messaging"
import { computeClaimContentHash, CONSTANT_SECRET_HASH } from "@obsidion/l1-bridge"
import { Network, AssertedTokenContract } from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { buildTeeOperation, sendEmptyTxs } from "@obsidion/sdk"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { Capsule } from "@aztec/stdlib/tx"
import { MAX_CLAIM_ATTEMPTS, PER_ATTEMPT_TIMEOUT_MS } from "./constants.js"
import type { Address, Hex } from "viem"
import { classifyClaimError, NullifierConflictError, ClaimTimeoutError } from "./errors.js"
import type { ITEESigner } from "./tee/index.js"
import { withTimeout } from "./utils.js"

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
   * Drives oxide-client's `submit()` to get the full TEE-attested capsule
   * payload landed in one batch. Retries up to MAX_CLAIM_ATTEMPTS on
   * mempool nullifier conflicts or per-attempt timeouts.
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

    // `submit()` needs the inbox message key — same value as our computed
    // messageHash above (it's used as the leaf-hash arg to
    // `node.getL1ToL2MessageMembershipWitness`).
    const messageKey = await this.computeMessageHash(params)

    const payment = feePaymentMethod ?? this.config.feePaymentMethod

    for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt++) {
      this.logger.info(`Claim attempt ${attempt + 1}/${MAX_CLAIM_ATTEMPTS}`)

      // Refresh `maxFeesPerGas` per attempt with extra headroom for prove-time
      // floor drift. Upstream `BaseWallet.completeFeeOptions` pads
      // `getCurrentMinFees()` by 1.5×, which is sampled BEFORE the 3-5s
      // ClientIVC proof and routinely falls behind a rising testnet floor —
      // the submit then rejects with `Invalid tx: Insufficient fee per gas`
      // and the retry loop repeats the same race shape. 4× gives enough
      // ceiling to ride the prove window through a moving floor.
      const minFees = await this.wallet.node.getCurrentMinFees()
      const CLAIM_FEE_MULTIPLIER = 4n
      const gasSettings = GasSettings.fallback({
        maxFeesPerGas: minFees.mul(CLAIM_FEE_MULTIPLIER),
      })

      try {
        const result = await withTimeout(
          (async () => {
            // Build + simulate + TEE-sign via the SDK's internalized dispatch
            // helper. This used to call `@oxide/oxide-client/l2_operations.submit`
            // directly, but `buildTeeOperation` is the canonical entry point
            // (the same one app-side flows go through) and avoids any local
            // vendor divergence on `@oxide/oxide-client`.
            const { batchCall, sendOpts } = await buildTeeOperation(
              {
                wallet: this.wallet,
                node: this.wallet.node,
                paymentMethod: payment,
              },
              this.adminAccount.getAddress(),
              {
                tokenContract: bridge,
                signer: this.teeSigner,
                operations: [
                  {
                    kind: "claim",
                    recipient: params.recipient,
                    amount: params.amount,
                    sharedSecret: sharedSecretFr,
                    messageLeafIndex: params.messageLeafIndex,
                    messageKey,
                  },
                ],
                // Mirrors the upstream `submit()` claim branch:
                //   contract.methods.claim(recipient, amount, sharedSecret, Fr(leafIndex))
                buildOperationCall: (op, capsules: Capsule[]) => {
                  if (op.kind !== "claim") {
                    throw new Error(
                      `[L2Claimer] unexpected operation kind '${op.kind}' — relayer only batches 'claim'`,
                    )
                  }
                  return bridge.methods
                    .claim(op.recipient, op.amount, op.sharedSecret, new Fr(op.messageLeafIndex))
                    .with({ capsules })
                },
                // Claim has no nullified notes; resolveSpendMetadata is unreachable.
              },
            )

            // Dispatch with our caller-supplied `gasSettings` merged into the
            // helper's `{ paymentMethod }` fee. `BuildTeeOperationSendOpts.fee`
            // is intentionally `gasSettings`-free (see the INVARIANT in
            // `teeOperation.ts`) precisely so callers can layer it in here.
            const { receipt } = await batchCall.send({
              from: this.adminAccount.getAddress(),
              ...sendOpts,
              fee: { ...sendOpts.fee!, gasSettings },
            })

            return { receipt }
          })(),
          PER_ATTEMPT_TIMEOUT_MS,
          `claim attempt ${attempt + 1}`,
        )

        this.logger.info(`Claim successful: ${result.receipt.txHash.toString()}`)
        return result.receipt
      } catch (err) {
        const classified = classifyClaimError(err, attempt + 1, PER_ATTEMPT_TIMEOUT_MS)
        const isRetryable =
          classified instanceof NullifierConflictError || classified instanceof ClaimTimeoutError

        if (isRetryable && attempt < MAX_CLAIM_ATTEMPTS - 1) {
          this.logger.warn(
            `Claim attempt ${attempt + 1} failed: ${
              classified instanceof NullifierConflictError ? "nullifier conflict" : "timeout"
            }. Retrying...`,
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
