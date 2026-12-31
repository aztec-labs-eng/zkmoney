import {
  trackSubmission,
  type DappCallPayload,
  type SubmissionTracker,
} from "@obsidion/front-core/headless"
import { runOperation, type FlowCancelled, type RunSession } from "../../operations/operations"
import { dappCallSummary } from "../../activity/dappCallView"

/** What the send hands the wallet: the id its proof reports under, and where to save its hash. */
export interface DappSendHooks {
  operationId: string
  /** Saves the hash on the Operation before the node takes the transaction. */
  onTxHash: (txHash: string) => Promise<void>
}

/** How a dapp's send ended: `settled` once its receipt is in, else the chain settles it later. */
export interface DappSent {
  txHash: string
  settled: boolean
}

/**
 * Runs a connected dapp's transaction as one user Operation, so it shows in Activity and the
 * notifications panel and survives a reload like any other send. The Operation is the dapp call's
 * only record. A send that returns at submit leaves the Operation to the chain. So does a failure
 * past the submit boundary, unless a receipt says the send failed: the transaction may still land,
 * so the dapp gets its hash, not an error.
 */
export function runDappSend(
  session: RunSession,
  cancelled: FlowCancelled,
  node: Parameters<SubmissionTracker["survived"]>[0],
  call: DappCallPayload,
  send: (hooks: DappSendHooks) => Promise<DappSent>,
): Promise<DappSent> {
  const operationId = crypto.randomUUID()
  const input = {
    operationId,
    flow: "dapp-call",
    summary: dappCallSummary(call),
    kind: "dapp-call",
    payload: call,
  } as const
  return runOperation(
    session,
    cancelled,
    input,
    async (op) => {
      const submission = trackSubmission(session.page.prover.progress, operationId)
      try {
        const sent = await send({ operationId, onTxHash: op.sent })
        if (!sent.settled) op.leaveToChain(sent.txHash)
        return sent
      } catch (err) {
        const inFlight = await submission.survived(node)
        if (!inFlight) throw err
        op.leaveToChain(inFlight)
        return { txHash: inFlight, settled: false }
      } finally {
        submission.stop()
      }
    },
    (sent) => sent.txHash,
  )
}
