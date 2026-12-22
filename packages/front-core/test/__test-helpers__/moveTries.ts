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

export type PositionalSend = (
  token: string,
  amount: bigint,
  onTxHash: TxHashCallback,
  signal?: AbortSignal,
  auth?: SendAuth,
) => Promise<unknown>

export function moveTries(
  operations: Pick<Operations, "begin" | "apply" | "remove" | "release" | "view">,
  node: Pick<OutcomeNode, "getTxReceipt">,
  now: () => number,
) {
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
  const asSend =
    (send: PositionalSend) =>
    ({ token, amount }: TokenAmount, attempt: MoveAttempt) =>
      tryOf(attempt, (onTxHash) =>
        send(token, BigInt(amount), onTxHash, attempt.signal, attempt.auth),
      )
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
  const asFund =
    (fund: (onTxHash: FundingTxHash) => Promise<unknown>) =>
    async (_record: BackupRotationRecord, funding: BackupFunding, onTxHash: FundingTxHash) => {
      pays.set(funding.localId, funding.operationId)
      await run(funding.operationId, "withdraw", () => fund(onTxHash))
    }
  const stamp = async (localId: string, txHash: string) => {
    const operationId = pays.get(localId)
    if (operationId) await operations.apply(operationId, { type: "sent", txHash })
  }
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
    statesOf: async (sends: readonly (MoveSend & { skipped?: true })[]) =>
      Promise.all(sends.map(async (send) => (await joined(send)).state)),
    failing: (err: unknown) => asSend(async () => Promise.reject(err)),
    failingRefund: (err: unknown) => asRefund(async () => Promise.reject(err)),
  }
}
