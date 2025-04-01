import { useEffect, useState } from "react";
import { Loader2, CheckCircle, XCircle, AlertCircle, ExternalLink } from "lucide-react";
import { TransactionQueueItem } from "../backend/services/TransactionQueueService";
import { EXPLORER_URL, shortenTxHash } from "src/utils";

interface TransactionToastProps {
  transaction: TransactionQueueItem
  onClose: () => void
}

export function TransactionToast({ transaction, onClose }: TransactionToastProps) {
  const [timeElapsed, setTimeElapsed] = useState(0)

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
    return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`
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
      case "pending": return "Pending"
      case "signing": return "Signing"
      case "proving": return "Proving"
      case "simulating": return "Simulating"
      case "sending": return "Sending"
      case "success": return "Success"
    }
  }

  const estimatedTimeRemaining = transaction.estimatedDuration
    ? Math.max(0, transaction.estimatedDuration - timeElapsed)
    : undefined

    return (
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg p-4 mb-2 max-w-md w-full border border-gray-200 dark:border-gray-700">
        <div className="flex justify-between items-start">
          <div className="flex items-center gap-3">
            {getStatusIcon()}
            <div>
              <h3 className="font-medium text-gray-900 dark:text-white">{transaction.description}</h3>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {getStatusText()}
                {transaction.status !== "success" && transaction.status !== "failed" && 
                  ` - ${formatTime(timeElapsed)} elapsed`}
                {estimatedTimeRemaining !== undefined && transaction.status !== "success" && transaction.status !== "failed" && 
                  ` (~ ${formatTime(estimatedTimeRemaining)} remaining)`}
              </p>
            </div>
          </div>
          <button 
            onClick={onClose}
            className="text-gray-400 hover:text-gray-500 dark:text-gray-500 dark:hover:text-gray-400"
          >
            ×
          </button>
        </div>

        {transaction.status !== "success" && transaction.status !== "failed" && (
        <div className="mt-3">
          <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2">
            <div 
              className="bg-purple-600 dark:bg-blue-600 h-2 rounded-full" 
              style={{ width: `${transaction.progress}%` }}
            ></div>
          </div>
        </div>
      )}
      
      {transaction.error && (
        <div className="mt-2 text-sm text-red-600 dark:text-red-400 flex items-center gap-1">
          <AlertCircle className="w-4 h-4" />
          <span>{transaction.error}</span>
        </div>
      )}
      
      {transaction.txHash && (
        <div className="mt-2 text-sm">
          <a 
            href={`${EXPLORER_URL}${transaction.txHash}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-purple-600 dark:text-blue-400 hover:underline flex items-center gap-1"
          >
            <span>View: {shortenTxHash(transaction.txHash)}</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      )}
    </div>
  )
}

