import { useEffect, useState } from "react"
import { Loader2, CheckCircle, XCircle, AlertCircle, ExternalLink, Shield } from "lucide-react"
import { TransactionQueueItem } from "../../backend/services/TransactionQueueService"
import { EXPLORER_URL, shortenTxHash } from "src/utils"

interface TransactionToastProps {
  transaction: TransactionQueueItem
  onClose: () => void
}

export function TransactionToast({ transaction, onClose }: TransactionToastProps) {
  const [timeElapsed, setTimeElapsed] = useState(0)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    const interval = setInterval(() => {
      if (transaction.status !== "success" && transaction.status !== "failed") {
        setTimeElapsed(Date.now() - transaction.startTime)
      }
    }, 1000)

    return () => clearInterval(interval)
  }, [transaction.status, transaction.startTime])

  const formatTime = (ms: number) => {
    const seconds = Math.floor(ms / 1000)
    if (seconds < 60) return `${seconds}s`
    const minutes = Math.floor(seconds / 60)
    const remainingSeconds = seconds % 60
    return `${minutes}:${remainingSeconds.toString().padStart(2, "0")}`
  }

  const getStatusIcon = () => {
    switch (transaction.status) {
      case "success":
        return <CheckCircle className="w-4 h-4 text-green-500" />
      case "failed":
        return <XCircle className="w-4 h-4 text-red-500" />
      default:
        return <Loader2 className="w-4 h-4 text-blue-500 dark:text-blue-400 animate-spin" />
    }
  }

  const getStatusText = () => {
    switch (transaction.status) {
      case "pending":
        return "Pending"
      case "initializing":
        return "Initializing"
      case "signing":
        return "Signing"
      case "proving":
        return "Proving"
      case "simulating":
        return "Simulating"
      case "proving and sending":
        return "Proving & Sending"
      case "constructing":
        return "Constructing"
      case "checking":
        return "Checking"
      case "mining":
        return "Mining"
      case "sending":
        return "Sending"
      case "success":
        return "Success"
      case "failed":
        return "Failed"
      default:
        return transaction.status
          ? (transaction.status as string).charAt(0).toUpperCase() +
              (transaction.status as string).slice(1)
          : "Processing"
    }
  }

  const getExpandedStatusContent = () => {
    switch (transaction.status) {
      case "initializing":
        return (
          <div className="text-sm text-gray-600 dark:text-gray-300 space-y-3 p-1">
            <div className="flex items-center space-x-2">
              <Loader2 className="w-4 h-4 text-purple-500 dark:text-blue-400 animate-spin" />
              <p className="font-medium">Initializing transaction</p>
            </div>
            <p className="pl-6">Setting up transaction parameters.</p>
          </div>
        )
      case "signing":
        return (
          <div className="text-sm text-gray-600 dark:text-gray-300 space-y-3 p-1">
            <div className="flex items-center space-x-2">
              <Loader2 className="w-4 h-4 text-purple-500 dark:text-blue-400 animate-spin" />
              <p className="font-medium">Waiting for signature confirmation</p>
            </div>
            <p className="pl-6">This step authorizes the transaction with your wallet.</p>
            <p className="pl-6 text-xs text-gray-500 dark:text-gray-400">
              Keep your wallet app open to complete this step.
            </p>
          </div>
        )
      case "proving":
        return (
          <div className="text-sm text-gray-600 dark:text-gray-300 space-y-3 p-1">
            <div className="flex items-center space-x-2">
              <Shield className="w-4 h-4 text-purple-500 dark:text-blue-400" />
              <p className="font-medium">Generating zero-knowledge proof</p>
            </div>
            <p className="pl-6">
              This process verifies your transaction while keeping your data private.
            </p>
            <p className="pl-6 text-xs text-gray-500 dark:text-gray-400">
              This typically takes 20-40 seconds to complete.
            </p>
          </div>
        )
      case "proving and sending":
        return (
          <div className="text-sm text-gray-600 dark:text-gray-300 space-y-3 p-1">
            <div className="flex items-center space-x-2">
              <Shield className="w-4 h-4 text-purple-500 dark:text-blue-400" />
              <p className="font-medium">Generating proof and preparing to send</p>
            </div>
            <p className="pl-6">Creating a privacy-preserving proof and preparing to submit.</p>
          </div>
        )
      case "simulating":
        return (
          <div className="text-sm text-gray-600 dark:text-gray-300 space-y-3 p-1">
            <div className="flex items-center space-x-2">
              <Loader2 className="w-4 h-4 text-purple-500 dark:text-blue-400 animate-spin" />
              <p className="font-medium">Simulating transaction outcome</p>
            </div>
            <p className="pl-6">
              Testing the transaction before submitting to ensure it will succeed.
            </p>
            <p className="pl-6 text-xs text-gray-500 dark:text-gray-400">
              This helps avoid unnecessary gas fees from failed transactions.
            </p>
          </div>
        )
      case "constructing":
        return (
          <div className="text-sm text-gray-600 dark:text-gray-300 space-y-3 p-1">
            <div className="flex items-center space-x-2">
              <Loader2 className="w-4 h-4 text-purple-500 dark:text-blue-400 animate-spin" />
              <p className="font-medium">Constructing transaction</p>
            </div>
            <p className="pl-6">Building the transaction data structure with your parameters.</p>
          </div>
        )
      case "checking":
        return (
          <div className="text-sm text-gray-600 dark:text-gray-300 space-y-3 p-1">
            <div className="flex items-center space-x-2">
              <Loader2 className="w-4 h-4 text-purple-500 dark:text-blue-400 animate-spin" />
              <p className="font-medium">Checking transaction requirements</p>
            </div>
            <p className="pl-6">Verifying that all requirements are met before proceeding.</p>
          </div>
        )
      case "sending":
        return (
          <div className="text-sm text-gray-600 dark:text-gray-300 space-y-3 p-1">
            <div className="flex items-center space-x-2">
              <Loader2 className="w-4 h-4 text-purple-500 dark:text-blue-400 animate-spin" />
              <p className="font-medium">Submitting transaction to the network</p>
            </div>
            <p className="pl-6">Your transaction is being sent and will be confirmed shortly.</p>
            <p className="pl-6 text-xs text-gray-500 dark:text-gray-400">
              The transaction will be viewable on-chain once confirmed.
            </p>
          </div>
        )
      case "mining":
        return (
          <div className="text-sm text-gray-600 dark:text-gray-300 space-y-3 p-1">
            <div className="flex items-center space-x-2">
              <Loader2 className="w-4 h-4 text-purple-500 dark:text-blue-400 animate-spin" />
              <p className="font-medium">Mining transaction</p>
            </div>
            <p className="pl-6">Your transaction is being processed by the network.</p>
            <p className="pl-6 text-xs text-gray-500 dark:text-gray-400">
              Please wait for the transaction to be confirmed!
            </p>
          </div>
        )
      case "success":
        return (
          <div className="text-sm text-gray-600 dark:text-gray-300 space-y-3 p-1">
            <div className="flex items-center space-x-2">
              <p className="font-medium text-green-600 dark:text-green-400">
                Transaction successfully completed!
              </p>
            </div>
            <p className="pl-6">Your assets have been transferred securely.</p>
            {!transaction.txHash && (
              <p className="pl-6 text-xs text-gray-500 dark:text-gray-400">
                The transaction has been confirmed on the network.
              </p>
            )}
          </div>
        )
      case "failed":
        return (
          <div className="text-sm text-gray-600 dark:text-gray-300 space-y-3 p-1">
            <div className="flex items-center space-x-2">
              <XCircle className="w-4 h-4 text-red-500" />
              <p className="font-medium text-red-600 dark:text-red-400">
                Transaction failed to complete
              </p>
            </div>
            <p className="pl-6">Please check the error details and try again.</p>
            {!transaction.error && (
              <p className="pl-6 text-xs text-gray-500 dark:text-gray-400">
                The transaction could not be processed at this time.
              </p>
            )}
          </div>
        )
      default:
        return (
          <div className="text-sm text-gray-600 dark:text-gray-300 space-y-3 p-1">
            <div className="flex items-center space-x-2">
              <Loader2 className="w-4 h-4 text-purple-500 dark:text-blue-400 animate-spin" />
              <p className="font-medium">Transaction is being processed</p>
            </div>
            <p className="pl-6">Please wait while we handle your transaction.</p>
          </div>
        )
    }
  }

  const estimatedTimeRemaining = transaction.estimatedDuration
    ? Math.max(0, transaction.estimatedDuration - timeElapsed)
    : undefined

  const handleToastClick = (e: React.MouseEvent) => {
    // Ignore clicks on close button or external link
    if ((e.target as HTMLElement).closest("button") || (e.target as HTMLElement).closest("a")) {
      return
    }
    setExpanded(!expanded)
  }

  // Function to get a user-friendly error message
  const getReadableErrorMessage = (errorMessage: string | undefined) => {
    if (!errorMessage) return undefined

    // Check for "No notes to claim" error
    if (errorMessage.includes("No notes to claim for this email hash")) {
      return "This payment has already been claimed by the recipient."
    }

    // Check for other common errors and simplify them
    if (errorMessage.includes("Refund is not allowed yet")) {
      return "Refund is not allowed yet. Please try again later."
    }

    if (errorMessage.includes("Timeout")) {
      return "The operation timed out. Please try again."
    }

    if (errorMessage.includes("Insufficient funds")) {
      return "Insufficient funds to complete this transaction."
    }

    // Return original error if no specific handling
    return errorMessage
  }

  return (
    <div
      className={`bg-white dark:bg-gray-800 rounded-lg shadow-lg mb-2 max-w-md w-full border border-gray-200 dark:border-gray-700 transition-all duration-300 ease-in-out cursor-pointer ${
        expanded
          ? "scale-105 rounded-xl shadow-xl p-5 bg-gray-50 dark:bg-gray-800 border-purple-200 dark:border-blue-900"
          : "p-4 hover:shadow-md hover:bg-gray-50 dark:hover:bg-gray-750"
      }`}
      onClick={handleToastClick}
    >
      <div className="flex justify-between items-start">
        <div className="flex items-center gap-3">
          <div className={`transition-transform duration-300 ${expanded ? "scale-125" : ""}`}>
            {getStatusIcon()}
          </div>
          <div>
            <h3 className="font-medium text-gray-900 dark:text-white">{transaction.description}</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {getStatusText()}
              {transaction.status !== "success" &&
                transaction.status !== "failed" &&
                ` - ${formatTime(timeElapsed)} elapsed`}
              {estimatedTimeRemaining !== undefined &&
                transaction.status !== "success" &&
                transaction.status !== "failed" &&
                ` (~ ${formatTime(estimatedTimeRemaining)} remaining)`}
            </p>
          </div>
        </div>
        <button
          onClick={(e) => {
            e.stopPropagation()
            onClose()
          }}
          className="text-gray-400 hover:text-gray-500 dark:text-gray-500 dark:hover:text-gray-400"
        >
          ×
        </button>
      </div>

      {/* Expanded content */}
      {expanded && (
        <div className="mt-5 pt-5 border-t border-gray-200 dark:border-gray-700 transition-all duration-300 ease-in-out">
          <div
            className={`${
              expanded
                ? "transform transition-all duration-300 ease-in-out scale-100"
                : "scale-95 opacity-0"
            }`}
          >
            {getExpandedStatusContent()}
          </div>
        </div>
      )}

      {transaction.status !== "success" && transaction.status !== "failed" && (
        <div className="mt-3">
          <div
            className={`w-full bg-gray-200 dark:bg-gray-700 rounded-full transition-all duration-300 ${
              expanded ? "h-3" : "h-2"
            }`}
          >
            <div
              className={`bg-purple-600 dark:bg-blue-600 rounded-full transition-all duration-300 ${
                expanded ? "h-3" : "h-2"
              }`}
              style={{
                width: `${transaction.progress}%`,
                boxShadow: expanded ? "0 0 8px rgba(147, 51, 234, 0.3)" : "none",
              }}
            ></div>
          </div>
        </div>
      )}

      {transaction.error && (
        <div
          className={`mt-2 text-sm text-red-600 dark:text-red-400 flex items-center gap-1 transition-all duration-300 ${
            expanded ? "mt-4 text-base" : "mt-2 text-sm"
          }`}
        >
          <AlertCircle
            className={`transition-transform duration-300 ${expanded ? "w-5 h-5" : "w-4 h-4"}`}
          />
          <span>{getReadableErrorMessage(transaction.error)}</span>
        </div>
      )}

      {transaction.txHash && (
        <div className={`mt-2 ${expanded ? "mt-4" : "mt-2"}`}>
          <a
            href={`${EXPLORER_URL}${transaction.txHash}`}
            target="_blank"
            rel="noopener noreferrer"
            className={`text-purple-600 dark:text-blue-400 hover:underline flex items-center gap-1 transition-all duration-300 ${
              expanded ? "text-base" : "text-sm"
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            <span>View: {shortenTxHash(transaction.txHash)}</span>
            <ExternalLink
              className={`transition-transform duration-300 ${expanded ? "w-4 h-4" : "w-3 h-3"}`}
            />
          </a>
        </div>
      )}
    </div>
  )
}
