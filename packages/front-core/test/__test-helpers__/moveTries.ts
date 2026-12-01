import type { TxHashCallback } from "@obsidion/sdk"
import type {
  FundingTxHash,
  MoveAttempt,
  OutcomeNode,
  SendAuth,
} from "../../src/core/rotation/backupRotationFlow"
import { isFailedSubmission } from "../../src/core/services/transactions/trackSubmission"
import type {
  BackupFunding,
  BackupRotationRecord,
  MoveSend,
  TokenAmount,
} from "../../src/engine/backup/backupRotations"
import { moveSendState } from "../../src/engine/backup/moveSends"
import {
  operationIndex,
  withOperation,
  type Operations,
} from "../../src/engine/operations/operations"
import { loadRecords } from "../../src/engine/store/persistentStore"

/** A move send as the old positional fakes made it: its token and amount, then its try's parts. */
export type PositionalSend = (
  token: string,
  amount: bigint,
  onTxHash: TxHashCallback,
  signal?: AbortSignal,
  auth?: SendAuth,
) => Promise<unknown>

/**
 * The move's tries and the pay over `operations`, as wallet-features' runner runs them, for their
 * fakes. A try's Operation begins, the try claims its send, and the hash is on the Operation before
 * the move saves the try. The pay's withdraw Operation takes its hash from the tracker's `stamp`,
 * with the withdrawal row's, once the record holds the expiry. A throw before the hash leaves no
 * Operation; one after it fails the Operation once `node`'s receipt says the send failed, and
 * otherwise leaves it `sent` for the chain.
 */
export function moveTries(
  operations: Pick<Operations, "begin" | "apply" | "remove" | "release" | "view">,
  node: Pick<OutcomeNode, "getTxReceipt">,
  now: () => number,
) {
  /** Each pay's withdraw Operation, by its withdrawal row. */
  const pays = new Map<string, string>()
  const run = async (operationId: string, flow: string, send: () => Promise<unknown>) => {
    await operations.begin({ operationId, flow, summary: "" })
    try {
      await send()
    } catch (err) {
      const ops = operationIndex(await loadRecords(operations.view))
      const hashed = withOperation({ operationId }, ops).op?.txHash
      if (!hashed) await operations.remove(operationId)
      else if (isFailedSubmission(await node.getTxReceipt(hashed)))
        await operations.apply(operationId, {
          type: "failed",
          error: String(err),
          failure: { code: "unknown" },
          at: now(),
        })
      throw err
    } finally {
      operations.release(operationId)
    }
  }
  const tryOf = (attempt: MoveAttempt, send: (onTxHash: TxHashCallback) => Promise<unknown>) =>
    run(attempt.operationId, "backup-move", async () => {
      await attempt.claim()
      await send(async (hash, meta) => {
        await operations.apply(attempt.operationId, { type: "sent", txHash: hash })
        await attempt.onTxHash(hash, meta)
      })
    })
  /** A send as the move calls it, run as its try's Operation, from a positional fake. */
  const asSend =
    (send: PositionalSend) =>
    ({ token, amount }: TokenAmount, attempt: MoveAttempt) =>
      tryOf(attempt, (onTxHash) =>
        send(token, BigInt(amount), onTxHash, attempt.signal, attempt.auth),
      )
  /** A refund as the move calls it, run as its try's Operation. */
  const asRefund =
    (
      refund: (
        link: string,
        onTxHash: TxHashCallback,
        signal?: AbortSignal,
        auth?: SendAuth,
      ) => Promise<unknown>,
    ) =>
    (link: string, attempt: MoveAttempt) =>
      tryOf(attempt, (onTxHash) => refund(link, onTxHash, attempt.signal, attempt.auth))
  /** A pay as the flow calls it, run as its funding's withdraw Operation. */
  const asFund =
    (fund: (onTxHash: FundingTxHash) => Promise<unknown>) =>
    async (_record: BackupRotationRecord, funding: BackupFunding, onTxHash: FundingTxHash) => {
      pays.set(funding.localId, funding.operationId)
      await run(funding.operationId, "withdraw", () => fund(onTxHash))
    }
  /** The tracker's stamp: the pay's withdraw Operation takes the hash with its withdrawal row. */
  const stamp = async (localId: string, txHash: string) => {
    const operationId = pays.get(localId)
    if (operationId) await operations.apply(operationId, { type: "sent", txHash })
  }
  /** A send as it reads now: its saved fields, its state and its latest try's hash. */
  const joined = async <S extends MoveSend & { skipped?: true }>(send: S) => {
    const ops = operationIndex(await loadRecords(operations.view))
    const op = withOperation(send, ops).op
    return { ...send, state: moveSendState(send, ops), ...(op?.txHash && { txHash: op.txHash }) }
  }
  return {
    asSend,
    asRefund,
    asFund,
    stamp,
    joined,
    /** Each send's state as it reads now. */
    statesOf: async (sends: readonly (MoveSend & { skipped?: true })[]) =>
      Promise.all(sends.map(async (send) => (await joined(send)).state)),
    /** A send whose try takes its send and then throws `err`, as a closed prompt does. */
    failing: (err: unknown) => asSend(async () => Promise.reject(err)),
    /** A refund whose try takes its link and then throws `err`. */
    failingRefund: (err: unknown) => asRefund(async () => Promise.reject(err)),
  }
}
