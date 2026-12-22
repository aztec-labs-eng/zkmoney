import {
  TxInFlightError,
  trackSubmission,
  type MoveAttempt,
  type SubmissionTracker,
} from "@obsidion/front-core/headless"
import type { TxHashCallback } from "@obsidion/sdk"
import {
  runBackgroundOperation,
  runOperation,
  type FlowCancelled,
  type OperationHandle,
  type RunSession,
} from "../../operations/operations"

export function runMoveSend(
  session: RunSession,
  cancelled: FlowCancelled,
  node: Parameters<SubmissionTracker["survived"]>[0],
  attempt: Pick<MoveAttempt, "operationId" | "prompt" | "onTxHash"> &
    Partial<Pick<MoveAttempt, "claim">>,
  summary: string,
  send: (onTxHash: TxHashCallback) => Promise<unknown>,
): Promise<void> {
  const input = { operationId: attempt.operationId, flow: "backup-move", summary } as const
  const run = async (op: OperationHandle) => {
    await attempt.claim?.()
    let sent: string | undefined
    const submission = trackSubmission(session.page.prover.progress, attempt.operationId)
    try {
      await send(async (txHash, meta) => {
        await op.sent(txHash)
        sent = txHash
        await attempt.onTxHash(txHash, meta)
      })
    } catch (err) {
      const inFlight = await submission.survived(node)
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
      if (inFlight) throw new TxInFlightError(inFlight, err)
      throw err
    } finally {
      submission.stop()
    }
    op.leaveToChain(sent)
  }
  return attempt.prompt
    ? runOperation(session, cancelled, input, run)
    : runBackgroundOperation(session, cancelled, input, run)
}
