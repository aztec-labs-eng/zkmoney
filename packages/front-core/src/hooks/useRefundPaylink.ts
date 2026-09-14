import { useCallback, useState } from "react"
import { PaylinkActionEnum } from "@obsidion/sdk"
import { TransactionStorage, refundParamsFromRow } from "src/core"
import { PaylinkTransaction } from "src/types"
import { usePaylink } from "./usePaylink"
import { usePaylinkEmail } from "./usePaylinkEmail"

export interface RefundPaylinkResult {
  success: boolean
  error?: string
  queueId?: string
  operationId?: string
  txHash?: string
  submittedTrackingFailed?: boolean
}

/**
 * Creator-side refund for a stored paylink row, keyed by claim URL. Resolves the PAY row, decodes
 * the refund params and delegates to the direct or email refund hook.
 */
export const useRefundPaylink = () => {
  const { refundPaylink } = usePaylink()
  const { refundPayment, paylinkService } = usePaylinkEmail()
  const [isRefunding, setIsRefunding] = useState(false)

  const startRefund = useCallback(
    async (claimURL: string): Promise<RefundPaylinkResult> => {
      setIsRefunding(true)
      try {
        // Resolve the original paylink tx.
        const existing = await TransactionStorage.get().getTransactions()
        const row = existing.find((t) => {
          const p = t as PaylinkTransaction
          if (p.paylink !== claimURL) return false
          // Refund rows store the action under the legacy `emailPaymentAction`
          // field (TransactionStorage writes `emailPaymentAction: params.action`).
          if (p.emailPaymentAction === PaylinkActionEnum.CLAIM_BACK) return false
          if (p.isRefunded) return false
          if (p.isMigrated) return false
          return true
        }) as PaylinkTransaction | undefined
        if (!row) {
          return { success: false, error: "Could not find this paylink in your history." }
        }

        const params = await refundParamsFromRow(row)
        if (!params) {
          return { success: false, error: "This paylink can no longer be refunded." }
        }

        if (!paylinkService) {
          return { success: false, error: "Payment service not initialized" }
        }

        const forwarded = { memo: (row as PaylinkTransaction).memo }
        const result =
          params.paylinkType === "paylinkDirect"
            ? await refundPaylink(params, forwarded)
            : await refundPayment(params, forwarded)

        return {
          success: result.success,
          error: result.error,
          queueId: result.queueId,
          operationId: result.operationId,
          txHash: result.txHash,
          submittedTrackingFailed: result.submittedTrackingFailed,
        }
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : "Unknown error",
        }
      } finally {
        setIsRefunding(false)
      }
    },
    [refundPaylink, refundPayment, paylinkService],
  )

  return { startRefund, isRefunding }
}
