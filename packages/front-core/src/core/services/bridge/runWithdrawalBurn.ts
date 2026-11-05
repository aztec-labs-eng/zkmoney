import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import type { Hex } from "viem"
import type { Database, Write } from "../../../engine/database"
import { bestEffort } from "../../../engine/errors"
import type { Failure } from "../../../engine/errors"
import {
  revivePendingWithdrawal,
  trackWithdrawalSubmission,
} from "../../../engine/withdrawalTracker"
import { newWithdrawalLocalId } from "../../../engine/withdrawals"
import type { Withdrawals } from "../../../engine/withdrawals"
import { conflictingPendingTx } from "../transactions/trackSubmission"
import type { WithdrawalRecord } from "./types"

export interface WithdrawalBurnResult {
  txHash: string
  blockNumber: number
}

export interface WithdrawalBurnInput<R extends WithdrawalBurnResult> {
  store: Withdrawals
  /** Answers whether a burn that threw may still land. */
  node: Pick<AztecNode, "getTxReceipt">
  networkId: string
  operationId: string
  /** The record seeded before the burn is sent, so a reload mid-prove finds it. */
  record: Omit<WithdrawalRecord, "localId" | "operationId">
  /** The row key a caller chose ahead of the seed, one no row holds yet; a fresh one otherwise. */
  localId?: string
  /**
   * The caller's own records, staged in the write on `db` that seeds the withdrawal and removed in
   * the write that drops the seed.
   */
  seed?: {
    db: Database
    stage(record: WithdrawalRecord, w: Write): Promise<void>
    unstage(record: WithdrawalRecord, w: Write): Promise<void>
  }
  /** Runs once the record is seeded, before the burn. */
  onSeeded?: (record: WithdrawalRecord) => Promise<void>
  /**
   * Signs, proves and sends the burn off the persisted record; resolves on the L2 receipt. Hands
   * `onTxHash` to the sdk, which awaits it before the node takes the burn.
   */
  burn: (record: WithdrawalRecord, onTxHash: (txHash: string) => Promise<void>) => Promise<R>
  /** The mined amount and tip; the seeded record's figures stand in when absent or rejected. */
  minedFigures?: (result: R) => Promise<{ amount: string; relayerTip: string } | undefined>
  /** A cancel before the burn went out: its seed is dropped, not failed. */
  isCancelled(error: unknown): boolean
  /** What a burn that never went out records. */
  failure(error: unknown): Failure
  /** The error a node's refusal throws: `earlier` when an earlier withdrawal holds the notes. */
  conflict(txHash: Hex, earlier: boolean, cause: unknown): Error
  /** Wakes the tracker once the burn is, or may be, on chain. */
  wake(): void
}

/**
 * The record, with `result` once the burn mined. Without `result` the burn may still land, under
 * `txHash`, and the chain and the tracker settle it.
 */
export interface WithdrawalBurnOutcome<R> {
  record: WithdrawalRecord
  result?: R
  txHash?: string
}

/**
 * The one burn sequence behind every L2→L1 exit. Seeds the withdrawal record and runs the burn,
 * which saves its hash on the record before the node takes it. A burn that may still land is
 * returned unmined. One a node refused because a burn it holds spends the same notes drops its seed
 * and puts that earlier withdrawal back to pending. One that never went out drops its seed on a
 * cancel and is marked `failed` otherwise, then rethrows. Nothing after the mine fails the record.
 */
export async function runWithdrawalBurn<R extends WithdrawalBurnResult>(
  input: WithdrawalBurnInput<R>,
): Promise<WithdrawalBurnOutcome<R>> {
  const { store } = input
  await store.ready
  const localId = input.localId ?? newWithdrawalLocalId()
  const seed = (w?: Write) =>
    store.create(
      { ...input.record, localId, operationId: input.operationId, networkId: input.networkId },
      w,
    )
  const { seed: own } = input
  const record = own
    ? await own.db.write(async (w) => {
        const created = await seed(w)
        await own.stage(created, w)
        return created
      })
    : await seed()
  const drop = () =>
    own
      ? own.db.write(async (w) => {
          await store.remove(localId, w)
          await own.unstage(record, w)
        })
      : store.remove(localId)
  const submission = trackWithdrawalSubmission(store, localId, input.operationId)
  let result: R
  try {
    await input.onSeeded?.(record)
    result = await input.burn(record, submission.stamp)
  } catch (err) {
    const conflict = conflictingPendingTx(err)
    if (conflict) {
      await bestEffort("unknown", drop())
      const earlier = await bestEffort("unknown", revivePendingWithdrawal(store, conflict))
      if (earlier) input.wake()
      throw input.conflict(conflict, Boolean(earlier), err)
    }
    const pending = await submission.recover(input.node)
    if (pending) {
      input.wake()
      return { record: pending, txHash: pending.l2TxHash ?? submission.txHash }
    }
    if (input.isCancelled(err)) {
      await bestEffort("unknown", drop())
    } else {
      const failed = { phase: "failed", failure: input.failure(err) } as const
      await bestEffort("unknown", store.apply(localId, { type: "patch", fields: failed }))
    }
    throw err
  } finally {
    submission.stop()
  }
  const figures = input.minedFigures && (await bestEffort("unknown", input.minedFigures(result)))
  const mined = await bestEffort(
    "unknown",
    store.apply(localId, {
      type: "mined",
      l2TxHash: result.txHash,
      blockNumber: result.blockNumber,
      rawAmount: figures?.amount ?? record.rawAmount ?? "0",
      relayerTip: figures?.relayerTip ?? record.relayerTip,
    }),
  )
  if (!mined) {
    // Mined but not recorded as such: the tracker picks it up from the stamped hash.
    return { record: (await store.get(localId)) ?? record, txHash: result.txHash }
  }
  input.wake()
  return { record: mined, result }
}
