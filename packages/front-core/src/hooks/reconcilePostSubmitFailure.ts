import type { TxLifecycleService } from "src/core"
import { logger } from "src/utils/logger"

/**
 * Reconcile a paylink-create failure that surfaces AFTER the deploy tx is
 * on-chain.
 *
 * `createPaylinkContract` already returned a txHash (the deploy tx is
 * submitted) but a later step — `patchTxHash`, `patchPaylinkSynthRow`, or
 * `generatePaymentLink` — threw. Writing FAILED would mis-classify a submitted
 * tx, so leave the row in its pre-mining state for the polling loop to
 * reconcile via the already-patched on-chain hash, best-effort re-patch the
 * hash for safety, and flag `submittedTrackingFailed` so the caller treats it
 * as a non-retryable submitted state instead of a generic failure.
 *
 * Shared verbatim by `usePaylink.createDirectPaylink` and
 * `usePaylinkEmail.createEmailPaylink`; `logPrefix` (`"[usePaylink]"` /
 * `"[usePaylinkEmail]"`) distinguishes the caller in console diagnostics.
 */
export async function reconcilePostSubmitFailure(
  txLifecycleService: Pick<TxLifecycleService, "patchTxHashForQueue">,
  queueId: string,
  submittedTxHash: string | undefined,
  error: unknown,
  logPrefix: string,
): Promise<{
  success: false
  error: string
  txHash: string | undefined
  queueId: string
  submittedTrackingFailed: true
}> {
  logger.error(
    `${logPrefix} paylink-deploy submitted but a post-submit step failed:`,
    error instanceof Error ? error.message : error,
  )
  try {
    // submittedTxHash is set in lockstep with `submitted` in the caller.
    await txLifecycleService.patchTxHashForQueue(queueId, submittedTxHash!)
  } catch (patchErr) {
    logger.error(`${logPrefix} patchTxHashForQueue failed in post-submit failure path:`, patchErr)
  }
  return {
    success: false,
    error: error instanceof Error ? error.message : "Unknown error occurred",
    txHash: submittedTxHash,
    queueId,
    submittedTrackingFailed: true,
  }
}
