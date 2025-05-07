import { useState } from "react"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { Loader2, AlertCircle } from "lucide-react"
import cn from "classnames"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { TransactionService, AccountStorage } from "src/backend/services"
import { EmailPaymentTransaction } from "src/types"
import { usePayToEmail, useServiceStatus } from "src/hooks"
import { getPaymentOptions } from "src/utils"
import { PayToEmailRefundTransactionResult } from "@obsidion/kernel"

interface RefundDepositProps {
  emailHash: string
  escrowSecret?: string
  kernelAccountAddress?: string
  partialAddress?: string
  tokenInfo?: {
    symbol: string
    name: string
    address: string
    logo: string
    amount: number
    decimals: number
    price: number
  } | null
  onSuccess?: () => void
  onCancel?: () => void
}

export function RefundDeposit({
  emailHash,
  escrowSecret,
  kernelAccountAddress,
  partialAddress,
  tokenInfo,
  onSuccess,
  onCancel,
}: RefundDepositProps) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { kernelAccount } = useAccountContext()
  const { pxe } = useNetworkContext()
  const { payToEmailService } = usePayToEmail()
  const [queueId, setQueueId] = useState<string | null>(null)

  // Connect to service status if queueId exists
  useServiceStatus(payToEmailService, queueId)

  // Helper to mark a transaction as claimed
  const markTransactionAsClaimed = (escrowSecret: string, kernelAccountAddress: string) => {
    try {
      console.log("[RefundDeposit] Marking transaction as claimed")
      const currentAccount = AccountStorage.getCurrentAccount()
      if (currentAccount) {
        // Find the original Pay To Email transaction that matches this secret and address
        const originalTxIndex = currentAccount.transactions.findIndex(
          (tx) =>
            "emailPaymentAction" in tx &&
            tx.emailPaymentAction === "Pay To Email" &&
            "escrowSecret" in tx &&
            tx.escrowSecret === escrowSecret &&
            "kernelAccountAddress" in tx &&
            tx.kernelAccountAddress === kernelAccountAddress,
        )

        if (originalTxIndex >= 0) {
          console.log("[RefundDeposit] Found original Pay To Email transaction, marking as claimed")
          // Cast to EmailPaymentTransaction to access email-specific properties
          const emailTx = currentAccount.transactions[originalTxIndex] as EmailPaymentTransaction
          emailTx.isClaimed = true
          // Clear the paylink since it's no longer valid
          emailTx.paylink = undefined
          AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
          console.log("[RefundDeposit] Original transaction marked as claimed")

          // Trigger the accountUpdated event to refresh UI
          const event = new Event("accountUpdated")
          window.dispatchEvent(event)

          return true
        } else {
          console.log("[RefundDeposit] Could not find original transaction to mark as claimed")
          return false
        }
      }
      return false
    } catch (error) {
      console.error("[RefundDeposit] Error marking transaction as claimed:", error)
      return false
    }
  }

  const handleRefundDeposit = async () => {
    console.log("[RefundDeposit] Refund button clicked")

    if (!kernelAccount || !pxe) {
      const errorMsg = "Wallet not connected. Please connect your wallet and try again."
      console.error(`[RefundDeposit] ${errorMsg}`)
      setError(errorMsg)
      return
    }

    if (!escrowSecret || !partialAddress) {
      const errorMsg = "Missing escrow details. Cannot perform refund."
      console.error(
        `[RefundDeposit] ${errorMsg} escrowSecret: ${!!escrowSecret}, partialAddress: ${!!partialAddress}`,
      )
      setError(errorMsg)
      return
    }

    if (!emailHash) {
      const errorMsg = "Missing email hash. Cannot perform refund."
      console.error(`[RefundDeposit] ${errorMsg}`)
      setError(errorMsg)
      return
    }

    if (!payToEmailService) {
      const errorMsg = "Payment service not initialized. Cannot perform refund."
      console.error(`[RefundDeposit] ${errorMsg}`)
      setError(errorMsg)
      return
    }

    setLoading(true)
    setError(null)

    try {
      // Get transaction queue service
      const queueService = TransactionQueueService.getInstance()

      // Create refund transaction queue item
      const refundQueueId = queueService.addToQueue("Refund Email Payment", 180000)
      setQueueId(refundQueueId)

      // Get payment options
      const paymentOptions = await getPaymentOptions(pxe)

      try {
        // Call refund method via the PayToEmailService
        const result: PayToEmailRefundTransactionResult = await payToEmailService.refundPayment(
          escrowSecret,
          partialAddress,
          emailHash,
          kernelAccount,
          paymentOptions,
        )
        const txHash = (await result.txHash).toString()

        // Create transaction record
        TransactionService.createEmailPaymentTransaction(
          refundQueueId,
          txHash,
          "Claim Back",
          tokenInfo, // Include token info if available
          undefined, // No recipient for refund (sent back to sender)
          escrowSecret,
          kernelAccountAddress,
          partialAddress,
          undefined,
        )
        //mark as being mined
        queueService.updateStatus(refundQueueId, "mining", 80, undefined, txHash)

        await result.txPromise
        // Update status to completed
        queueService.updateStatus(refundQueueId, "success", 100, undefined, txHash)
        TransactionService.updateTransactionCompletion(refundQueueId, "success", Date.now())
        // Clear stored payment data to invalidate the PayToEmail details
        localStorage.removeItem("obsidion_email_payment_data")
        console.log("[RefundDeposit] Cleared stored payment data from localStorage")

        // Mark the original Pay To Email transaction as refunded
        if (kernelAccountAddress) {
          try {
            const currentAccount = AccountStorage.getCurrentAccount()
            if (currentAccount) {
              // Find the original Pay To Email transaction that matches this secret and address
              const originalTxIndex = currentAccount.transactions.findIndex(
                (tx) =>
                  "emailPaymentAction" in tx &&
                  tx.emailPaymentAction === "Pay To Email" &&
                  "escrowSecret" in tx &&
                  tx.escrowSecret === escrowSecret &&
                  "kernelAccountAddress" in tx &&
                  tx.kernelAccountAddress === kernelAccountAddress,
              )

              if (originalTxIndex >= 0) {
                console.log(
                  "[RefundDeposit] Found original Pay To Email transaction, marking as refunded",
                )
                // Cast to EmailPaymentTransaction to access email-specific properties
                const emailTx = currentAccount.transactions[
                  originalTxIndex
                ] as EmailPaymentTransaction
                emailTx.isRefunded = true
                // Clear the paylink since it's no longer valid
                emailTx.paylink = undefined
                AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
                console.log("[RefundDeposit] Original transaction marked as refunded")
              }
            }
          } catch (markError) {
            console.error(
              "[RefundDeposit] Error while marking original transaction as refunded:",
              markError,
            )
          }
        }

        // Call onSuccess callback if provided
        if (onSuccess) {
          console.log("[RefundDeposit] Calling onSuccess callback")
          onSuccess()
        }
      } catch (err: any) {
        console.error("[RefundDeposit] Failed to refund deposit:", err)

        // Update queue status to reflect failure
        queueService.updateStatus(
          refundQueueId,
          "failed",
          100,
          err instanceof Error ? err.message : "Unknown error",
        )

        // Set transaction as failed
        TransactionService.updateTransactionCompletion(refundQueueId, "failed", Date.now())

        // Handle specific error cases
        const errorMessage = err instanceof Error ? err.message : "Unknown error occurred"

        // Check if the error indicates that the payment has already been claimed
        if (
          errorMessage.includes("No notes to claim for this email hash") &&
          kernelAccountAddress &&
          escrowSecret
        ) {
          console.log("[RefundDeposit] Error indicates payment has already been claimed")

          // Mark the transaction as claimed in the account storage
          const wasMarkedAsClaimed = markTransactionAsClaimed(escrowSecret, kernelAccountAddress)

          if (wasMarkedAsClaimed) {
            setError(
              "This payment has already been claimed by the recipient. It cannot be refunded.",
            )

            // Update UI after a short delay
            setTimeout(() => {
              if (onCancel) {
                onCancel()
              }
            }, 3000)
          }
        } else {
          // Default error handling for other cases
          setError(`Failed to refund deposit: ${errorMessage}`)
        }
      }
    } catch (err) {
      console.error("[RefundDeposit] Unexpected error:", err)
      setError("An unexpected error occurred. Please try again later.")
    } finally {
      setLoading(false)
      console.log("[RefundDeposit] Process finished, loading state set to false")
    }
  }

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50">
      <div className="bg-white dark:bg-gray-900 rounded-xl p-6 m-4 max-w-md w-full shadow-2xl border border-gray-100 dark:border-gray-800">
        <div className="flex items-center justify-between mb-6">
          <h3 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
            Refund Email Payment
          </h3>
          <button
            onClick={onCancel}
            className="text-gray-400 hover:text-gray-500 dark:hover:text-gray-300 transition-colors"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-5 w-5"
              viewBox="0 0 20 20"
              fill="currentColor"
            >
              <path
                fillRule="evenodd"
                d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                clipRule="evenodd"
              />
            </svg>
          </button>
        </div>

        <div className="w-full space-y-6">
          {error && (
            <div
              className={`rounded-lg p-4 flex items-start ${
                error.includes("cannot be refunded yet")
                  ? "bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-200 border border-amber-200 dark:border-amber-800"
                  : error.includes("already been claimed")
                  ? "bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-200 border border-blue-200 dark:border-blue-800"
                  : "bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-200 border border-red-200 dark:border-red-800"
              }`}
            >
              <div className="flex-shrink-0 mr-3">
                {error.includes("cannot be refunded yet") ? (
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    className="h-5 w-5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                    />
                  </svg>
                ) : error.includes("already been claimed") ? (
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    className="h-5 w-5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                    />
                  </svg>
                ) : (
                  <AlertCircle className="h-5 w-5" />
                )}
              </div>
              <div>
                <p className="font-medium">
                  {error.includes("cannot be refunded yet")
                    ? "Waiting Period Active"
                    : error.includes("already been claimed")
                    ? "Payment Already Claimed"
                    : "Error"}
                </p>
                <p className="text-sm mt-1">{error}</p>
                {error.includes("cannot be refunded yet") && (
                  <p className="text-xs mt-2 text-amber-600 dark:text-amber-300">
                    Try again later when the waiting period has elapsed.
                  </p>
                )}
              </div>
            </div>
          )}

          <div className="bg-gray-50 dark:bg-gray-800/50 rounded-lg p-4 border border-gray-100 dark:border-gray-700">
            <p className="text-gray-600 dark:text-gray-300 text-sm leading-relaxed">
              This will refund the tokens back to your wallet. Only use this if the recipient has
              not claimed the payment.
            </p>
          </div>

          <div className="flex gap-3 pt-2">
            <button
              onClick={onCancel}
              className="flex-1 px-4 py-2.5 text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-800 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-gray-500 dark:focus:ring-gray-400 focus:ring-offset-2 dark:focus:ring-offset-gray-900 transition-colors font-medium"
            >
              Cancel
            </button>

            <button
              onClick={handleRefundDeposit}
              disabled={loading || !payToEmailService}
              className={cn(
                "flex-1 px-4 py-2.5 flex items-center justify-center rounded-lg transition-all font-medium",
                loading || !payToEmailService
                  ? "bg-gray-300 dark:bg-gray-700 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                  : "bg-purple-600 dark:bg-blue-600 text-white hover:bg-purple-700 dark:hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-offset-2 dark:focus:ring-offset-gray-900 shadow-sm hover:shadow-md",
              )}
            >
              {loading ? (
                <div className="flex items-center">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Processing...
                </div>
              ) : (
                "Claim Back Payment"
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
