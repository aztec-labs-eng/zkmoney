import type { TrackedOutcome } from "src/core"

export interface TrackedFailure {
  success: false
  error: string
  queueId?: string
  operationId?: string
  txHash?: string
  submittedTrackingFailed?: boolean
}

/** Maps a failed runner outcome onto the hooks' result shape; ids are present whenever minted. */
export function failedResult(
  outcome: Exclude<TrackedOutcome<unknown>, { success: true }>,
): TrackedFailure {
  if (outcome.phase === "setup") {
    return {
      success: false,
      error: outcome.error,
      queueId: outcome.queueId,
      operationId: outcome.operationId,
    }
  }
  return {
    success: false,
    error: outcome.error,
    queueId: outcome.queueId,
    operationId: outcome.operationId,
    ...(outcome.txHash !== undefined ? { txHash: outcome.txHash } : {}),
    ...(outcome.submittedTrackingFailed ? { submittedTrackingFailed: true } : {}),
  }
}
