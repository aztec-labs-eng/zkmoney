import { useCallback, useState } from "react"
import { nextOperationId, PaylinkActionEnum } from "@obsidion/sdk"
import {
  TxLifecycleService,
  TransactionStorage,
  refundParamsFromRow,
  isPaylinkWithinGracePeriod,
  isPaylinkAlreadySpentRevert,
  PAYLINK_ALREADY_SPENT_MESSAGE,
} from "src/core"
import { PaylinkTransaction } from "src/types"
import { usePaylink } from "./usePaylink"
import { usePaylinkEmail } from "./usePaylinkEmail"

export interface RefundPaylinkResult {
  success: boolean
  error?: string
  queueId?: string
  operationId?: string
  txHash?: string
}

export interface RefundPaylinkOptions {
  /** Real abort predicate, forwarded to the underlying refund hook's SDK gate. */
  isCancelled: () => boolean
  /** Fired when the underlying hook's pre-dispatch abort gate terminalizes the row. */
  onPreDispatchAbortTerminalized?: () => void
  /** Fired with the minted ids BEFORE dispatch so the caller can wire the proving gate + cancel. */
  onIdsMinted?: (ids: { queueId: string; operationId: string }) => void
}

/**
 * Platform-free orchestration of a creator-side paylink refund from a stored
 * row. Composes the existing front-core refund hooks (`usePaylink.refundPaylink`
 * for direct, `usePaylinkEmail.refundPayment` for email/zk) and returns a
 * structured result — the caller (a platform host) owns any UI (Alert, modal).
 * This file MUST NOT import `react-native`.
 *
 * Resolves the original PAY row by `claimURL`, decodes refund params, derives
 * the grace-vs-expired flag, mints the lifecycle queue + operation ids (firing
 * `onIdsMinted` before dispatch), then routes to the type-specific refund hook.
 */
export const useRefundPaylink = () => {
  const { refundPaylink } = usePaylink()
  const { refundPayment, paylinkService } = usePaylinkEmail()
  const [isRefunding, setIsRefunding] = useState(false)

  const txLifecycleService = TxLifecycleService.getInstance()

  const startRefund = useCallback(
    async (claimURL: string, opts: RefundPaylinkOptions): Promise<RefundPaylinkResult> => {
      setIsRefunding(true)
      try {
        // Resolve the original PAY row by its claim URL. Exclude CLAIM_BACK /
        // refund rows and already-refunded rows so multiple unclaimed paylinks
        // stay individually addressable and a refunded one isn't re-refunded.
        const existing = await TransactionStorage.get().getTransactions()
        const row = existing.find((t) => {
          const p = t as PaylinkTransaction
          if (p.paylink !== claimURL) return false
          // Refund rows store the action under the legacy `emailPaymentAction`
          // field (TransactionStorage writes `emailPaymentAction: params.action`).
          if (p.emailPaymentAction === PaylinkActionEnum.CLAIM_BACK) return false
          if (p.isRefunded) return false
          return true
        }) as PaylinkTransaction | undefined
        if (!row) {
          return { success: false, error: "Could not find this paylink in your history." }
        }

        const params = await refundParamsFromRow(row)
        if (!params) {
          return { success: false, error: "This paylink can no longer be refunded." }
        }

        const gracePeriod = isPaylinkWithinGracePeriod(row, Math.floor(Date.now() / 1000))

        if (!paylinkService) {
          return { success: false, error: "Payment service not initialized" }
        }

        let queueId: string
        try {
          queueId = await txLifecycleService.startTrackingTx(
            PaylinkActionEnum.CLAIM_BACK,
            240000,
            paylinkService,
          )
        } catch (mintErr) {
          return {
            success: false,
            error: mintErr instanceof Error ? mintErr.message : "Failed to start refund",
          }
        }

        const operationId = nextOperationId("paylink-refund")
        const ids = { queueId, operationId }
        // Fire BEFORE dispatch so the caller can wire the proving gate + cancel.
        opts.onIdsMinted?.(ids)

        const forwarded = {
          isCancelled: opts.isCancelled,
          onPreDispatchAbortTerminalized: opts.onPreDispatchAbortTerminalized,
        }

        const result =
          params.paylinkType === "paylinkDirect"
            ? await refundPaylink(ids, params, gracePeriod, forwarded)
            : await refundPayment(ids, params, gracePeriod, forwarded)

        return {
          success: result.success,
          error: result.error,
          queueId: result.queueId ?? queueId,
          operationId,
          txHash: result.txHash,
        }
      } catch (err) {
        // Shared-nullifier already-spent revert → friendly message.
        if (isPaylinkAlreadySpentRevert(err)) {
          return { success: false, error: PAYLINK_ALREADY_SPENT_MESSAGE }
        }
        return {
          success: false,
          error: err instanceof Error ? err.message : "Unknown error",
        }
      } finally {
        setIsRefunding(false)
      }
    },
    [refundPaylink, refundPayment, paylinkService, txLifecycleService],
  )

  return { startRefund, isRefunding }
}
