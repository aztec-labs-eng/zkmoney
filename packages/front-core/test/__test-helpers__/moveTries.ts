import type { TxHashCallback } from "@obsidion/sdk"
import type { MoveAttempt, OutcomeNode, SendAuth } from "../../src/core/rotation/backupRotationFlow"
import { isFailedSubmission } from "../../src/core/services/transactions/trackSubmission"
import type { MoveSend, TokenAmount } from "../../src/engine/backup/backupRotations"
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
 * The move's tries over `operations`, as wallet-features' runner runs them, for a move's fakes. A
 * try's Operation begins, the try claims its send, and the hash is on the Operation before the move
 * saves the try. A throw before the hash leaves no Operation; one after it fails the Operation once
 * `node`'s receipt says the send failed, and otherwise leaves it `sent` for the chain.
 */
export function moveTries(
  operations: Pick<Operations, "begin" | "apply" | "remove" | "release" | "view">,
  node: Pick<OutcomeNode, "getTxReceipt">,
  now: () => number,
) {
  const tryOf = async (
    attempt: MoveAttempt,
    send: (onTxHash: TxHashCallback) => Promise<unknown>,
  ) => {
    const { operationId } = attempt
    await operations.begin({ operationId, flow: "backup-move", summary: "" })
    let hashed: string | undefined
    try {
      await attempt.claim()
      await send(async (hash, meta) => {
        await operations.apply(operationId, { type: "sent", txHash: hash })
        hashed = hash
        await attempt.onTxHash(hash, meta)
      })
    } catch (err) {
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
  /** A send as it reads now: its saved fields, its state and its latest try's hash. */
  const joined = async <S extends MoveSend & { skipped?: true }>(send: S) => {
    const ops = operationIndex(await loadRecords(operations.view))
    const op = withOperation(send, ops).op
    return { ...send, state: moveSendState(send, ops), ...(op?.txHash && { txHash: op.txHash }) }
  }
  return {
    asSend,
    asRefund,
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
