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

/**
 * Runs one try of a backup add's move send, or of a chunk from the previous account, as its
 * Operation: the user's when the try may prompt, else on the background reservation, so a covered
 * send the Task resumes waits for the user's. A try with a send to claim claims it once the
 * Operation began, so a second try finds it taken and its Operation goes unsent. The hash is on
 * the Operation before the move's record saves the try's expiry, and the Operation stays `sent`
 * for the chain, which settles or fails it. Past the submit boundary a failure is the chain's to
 * judge too, unless a receipt says the send failed.
 */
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
