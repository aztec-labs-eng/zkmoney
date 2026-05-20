/**
 * Shared job worker functions for sweep and withdraw operations.
 *
 * These are used by both the route handlers (new jobs) and
 * recoverIncompleteJobs (restarted jobs) to avoid duplicating
 * the orchestration logic.
 */

import { AztecAddress } from "@aztec/aztec.js/addresses"
import type { JobQueue } from "./JobQueue.js"
import type { SweepJobParams, ResweepJobParams, WithdrawJobParams } from "./JobQueue.js"
import type { BridgeService } from "./BridgeService.js"
import type { IRelayerStore } from "./db/IRelayerStore.js"
import { AlreadyConsumedError } from "./L1Withdrawer.js"
import assert from "assert"
import type { Hex } from "viem"
import type { Address } from "viem/accounts"

export interface SweepJobResult {
  sweepTxHash: Hex
  claimTxHash: Hex | null
  claimAlreadyNullified: boolean
  amount: string
  depositAddress: Address | undefined
}

export interface WithdrawJobResult {
  recipient: Address
  amount: string
  /**
   * L1 tx hash of the consumed portal.withdraw() call. Optional because the
   * already-consumed recovery path (a prior attempt succeeded but we couldn't
   * recover its tx hash from logs) still surfaces `done` — without the
   * Etherscan link.
   */
  txHash?: Hex
}

/**
 * Creates the async worker function for a sweep job.
 * Call `queue.enqueue(jobId, createSweepWorker(...))` to schedule it.
 */
export function createSweepWorker(
  jobId: string,
  params: SweepJobParams,
  bridgeService: BridgeService,
  store: IRelayerStore,
  queue: JobQueue,
  feePaymentMethod?: any,
): () => Promise<SweepJobResult> {
  return async () => {
    const recipientAddress = AztecAddress.fromString(params.recipient)

    assert(recipientAddress.isValid, "Invalid recipient address")

    await bridgeService.registerBridgeContracts()

    const result = await bridgeService.processDeposit(
      params.salt,
      params.recipientHash,
      params.recoveryAddress,
      recipientAddress,
      {
        recipient: recipientAddress,
        blindingSalt: params.blindingSalt,
        // Constructor sweep always uses sweepNonce 0. The resweep flow
        // will supply a different value from a dedicated job type.
        sweepNonce: 0n,
      },
      feePaymentMethod,
      async (phase, partialResult) => {
        const current = queue.getJob(jobId)
        if (current) {
          current.phase = phase
          current.updatedAt = Date.now()
          if (partialResult) {
            current.result = { ...(current.result as object), ...partialResult }
          }
          await store.updateJob(jobId, { phase, result: current.result })
        }
      },
    )

    return {
      sweepTxHash: result.sweep.txHash,
      claimTxHash: result.claimReceipt ? (result.claimReceipt.txHash.toString() as Hex) : null,
      claimAlreadyNullified: result.claimAlreadyNullified ?? false,
      amount: result.amount.toString(),
      depositAddress: result.sweep.depositAddress,
    }
  }
}

/**
 * Creates the async worker function for a re-sweep job. The deposit
 * contract already exists; the worker calls `StealthDeposit.sweep()` and
 * runs the L2 claim against the per-sweep nonce returned by the portal event.
 */
export function createResweepWorker(
  jobId: string,
  params: ResweepJobParams,
  bridgeService: BridgeService,
  store: IRelayerStore,
  queue: JobQueue,
  feePaymentMethod?: any,
): () => Promise<SweepJobResult> {
  return async () => {
    const recipientAddress = AztecAddress.fromString(params.recipient)
    assert(recipientAddress.isValid, "Invalid recipient address")

    await bridgeService.registerBridgeContracts()

    const result = await bridgeService.processResweep(
      params.depositAddress,
      recipientAddress,
      {
        recipient: recipientAddress,
        blindingSalt: params.blindingSalt,
      },
      feePaymentMethod,
      async (phase, partialResult) => {
        const current = queue.getJob(jobId)
        if (current) {
          current.phase = phase
          current.updatedAt = Date.now()
          if (partialResult) {
            current.result = { ...(current.result as object), ...partialResult }
          }
          await store.updateJob(jobId, { phase, result: current.result })
        }
      },
    )

    return {
      sweepTxHash: result.sweep.txHash,
      claimTxHash: result.claimReceipt ? (result.claimReceipt.txHash.toString() as Hex) : null,
      claimAlreadyNullified: result.claimAlreadyNullified ?? false,
      amount: result.amount.toString(),
      depositAddress: result.sweep.depositAddress,
    }
  }
}

/**
 * Creates the async worker function for a withdraw job.
 * Call `queue.enqueue(jobId, createWithdrawWorker(...))` to schedule it.
 */
export function createWithdrawWorker(
  params: WithdrawJobParams,
  bridgeService: BridgeService,
): () => Promise<WithdrawJobResult> {
  return async () => {
    try {
      const txHash = await bridgeService.withdrawFromL1({
        blockNumber: params.blockNumber,
        amount: BigInt(params.amount),
        recipient: params.recipient,
        l2TxHash: params.l2TxHash,
      })

      return {
        recipient: params.recipient,
        amount: params.amount,
        txHash,
      }
    } catch (err) {
      if (err instanceof AlreadyConsumedError) {
        // Prior attempt already consumed the message — the user's funds
        // arrived on L1. Surface as `done` without an l1TxHash so the mobile
        // bubble doesn't show `failed` on a successful withdrawal.
        return {
          recipient: params.recipient,
          amount: params.amount,
          txHash: undefined,
        }
      }
      throw err
    }
  }
}
