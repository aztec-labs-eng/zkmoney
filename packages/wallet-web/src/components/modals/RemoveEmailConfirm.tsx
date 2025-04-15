import { useState } from "react"
import { Loader2, AlertTriangle } from "lucide-react"
import { useAccountContext, useNetworkContext } from "src/contexts"
import { EmailStorage, TransactionService, AccountStorage } from "src/backend"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { useEmail } from "src/hooks"
import { getPaymentOptions } from "src/utils"

interface RemoveEmailConfirmProps {
  opened: boolean
  onClose: () => void
  email: string
}

const EMAIL_LEN = 64

export function RemoveEmailConfirm({ opened, onClose, email }: RemoveEmailConfirmProps) {
  const { kernelAccount } = useAccountContext()
  const { emailRegistryService } = useEmail()
  const { pxe } = useNetworkContext()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleRemoveEmail = async () => {
    if (!emailRegistryService || !kernelAccount || !pxe) {
      setError("Wallet not initialized")
      return
    }

    setLoading(true)
    setError(null)

    // Create transaction queue item - estimated 20s for full process
    const queueService = TransactionQueueService.getInstance()
    const queueId = queueService.addToQueue(`Remove Email from Registry`, 20000)
    queueService.updateStatus(queueId, "signing", 10)

    try {
      // Update status to simulating
      queueService.updateStatus(queueId, "simulating", 30)
      
      // Perform the email removal
      // Note: emailRegistryService.removeEmail only takes account and email parameters
      const txHash = await emailRegistryService.removeEmail(kernelAccount, email)
      console.log("txHash", txHash)
      
      // Get current time for successful completion
      const completionTime = Date.now();
    
      // Update status to completed
      queueService.updateStatus(queueId, "success", 100, undefined, txHash)
      
      if (!txHash) {
        throw new Error("Failed to remove email")
      }

      // Create transaction record
      TransactionService.createEmailRegistryTransaction(
        queueId,
        txHash,
        "Remove Email",
        email
      )
      
      // Update transaction timestamp and endTime in account storage
      const currentAccount = AccountStorage.getCurrentAccount()
      if (currentAccount) {
        const txIndex = currentAccount.transactions.findIndex((tx) => tx.queueId === queueId);
        if (txIndex >= 0) {
          currentAccount.transactions[txIndex].timestamp = completionTime;
          currentAccount.transactions[txIndex].endTime = completionTime;
          currentAccount.transactions[txIndex].status = "success";
          currentAccount.transactions[txIndex].queueId = undefined; // Remove queueId to mark as no longer active
          AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount);
        }
      }
      
      // Remove from local storage
      EmailStorage.removeEmailFromRegistry(kernelAccount.getAddress().toString())
      console.log("Email removed successfully from local storage")

      onClose()
    } catch (err) {
      console.error("Failed to remove email:", err)
      // Update queue status to failed with error message
      queueService.updateStatus(
        queueId, 
        "failed", 
        100, 
        err instanceof Error ? err.message : "Failed to remove email"
      )
      setError("Failed to remove email. Please try again.")
    } finally {
      setLoading(false)
    }
  }

  if (!opened) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[400px] rounded-lg bg-white dark:bg-gray-900 p-6 text-gray-900 dark:text-white shadow-xl">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-2xl font-bold text-gray-800 dark:text-gray-200">Remove Email</h2>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-gray-400 dark:focus:ring-gray-500 rounded-full p-1"
          >
            <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        <div className="flex flex-col items-center space-y-4 text-center">
          <AlertTriangle className="h-12 w-12 text-yellow-500" />
          <div>
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200 mb-2">
              Are you sure?
            </h3>
            <p className="text-gray-600 dark:text-gray-400">
              This will remove your email ({email}) from the registry. This action cannot be undone.
            </p>
          </div>

          {error && (
            <div className="mt-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
              {error}
            </div>
          )}

          <div className="flex gap-4 mt-6">
            <button
              onClick={onClose}
              className="px-4 py-2 text-gray-600 dark:text-gray-400 bg-gray-100 dark:bg-gray-800 rounded-md hover:bg-gray-200 dark:hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-gray-400 dark:focus:ring-gray-500 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleRemoveEmail}
              disabled={loading}
              className="px-4 py-2 text-white bg-red-500 rounded-md hover:bg-red-600 focus:outline-none focus:ring-2 focus:ring-red-500 focus:ring-offset-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? (
                <div className="flex items-center">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Removing...
                </div>
              ) : (
                "Remove Email"
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
