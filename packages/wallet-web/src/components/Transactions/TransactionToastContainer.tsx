import { useEffect, useState, useRef } from "react"
import { TransactionToast } from "./TransactionToast"
import {
  TransactionQueueService,
  TransactionQueueItem,
} from "../../backend/services/TransactionQueueService"
import { ChevronUp, ChevronDown, X, Bell } from "lucide-react"

interface TransactionToastComponentProps {
  transactionQueueService: TransactionQueueService
}

export function TransactionToastContainer({
  transactionQueueService,
}: TransactionToastComponentProps) {
  const [queue, setQueue] = useState<TransactionQueueItem[]>([])
  const [visibleToasts, setVisibleToasts] = useState<string[]>([])
  const [isTrayExpanded, setIsTrayExpanded] = useState(true)
  const [trayMinimized, setTrayMinimized] = useState(false)
  const [isAnimating, setIsAnimating] = useState(false)
  const autocollapseTimerRef = useRef<NodeJS.Timeout | null>(null)
  const hasActiveTransactionsRef = useRef(false)
  // Track completion times and auto-close timers for individual transactions
  const completionTimesRef = useRef<Map<string, number>>(new Map())
  const autoCloseTimersRef = useRef<Map<string, NodeJS.Timeout>>(new Map())

  // Function to start auto-collapse timer for the tray
  const startAutoCollapseTimer = () => {
    // Clear any existing timer
    if (autocollapseTimerRef.current) {
      clearTimeout(autocollapseTimerRef.current)
    }

    // Set timer to collapse tray after 10 seconds
    autocollapseTimerRef.current = setTimeout(() => {
      // Start animation first
      setIsAnimating(true)

      // Then after animation has started, collapse the tray
      setTimeout(() => {
        setIsTrayExpanded(false)

        // Reset animation state after collapse is complete
        setTimeout(() => {
          setIsAnimating(false)
        }, 300)
      }, 200)

      autocollapseTimerRef.current = null
    }, 10000)
  }

  // Function to start auto-close timer for a completed transaction
  const startAutoCloseTimer = (transactionId: string) => {
    // Clear any existing timer for this transaction
    const existingTimer = autoCloseTimersRef.current.get(transactionId)
    if (existingTimer) {
      clearTimeout(existingTimer)
    }

    // Set timer to auto-close after 30 seconds
    const timer = setTimeout(() => {
      console.log(
        `[TransactionToastContainer] Auto-closing completed transaction: ${transactionId}`,
      )

      // Remove from visible toasts
      setVisibleToasts((prev) => prev.filter((toastId) => toastId !== transactionId))

      // Immediately remove from queue (no delay for auto-close)
      transactionQueueService.removeFromQueue(transactionId)

      // Clean up tracking
      autoCloseTimersRef.current.delete(transactionId)
      completionTimesRef.current.delete(transactionId)
    }, 10000) // 10 seconds

    autoCloseTimersRef.current.set(transactionId, timer)
  }

  // Function to clear auto-close timer for a transaction
  const clearAutoCloseTimer = (transactionId: string) => {
    const timer = autoCloseTimersRef.current.get(transactionId)
    if (timer) {
      clearTimeout(timer)
      autoCloseTimersRef.current.delete(transactionId)
    }
    completionTimesRef.current.delete(transactionId)
  }

  // Clear timer when component unmounts
  useEffect(() => {
    return () => {
      if (autocollapseTimerRef.current) {
        clearTimeout(autocollapseTimerRef.current)
      }
      // Clear all auto-close timers
      autoCloseTimersRef.current.forEach((timer) => {
        clearTimeout(timer)
      })
      autoCloseTimersRef.current.clear()
      completionTimesRef.current.clear()
    }
  }, [])

  // Calculate if we have any active transactions
  const hasActiveTransactions = queue.some(
    (tx) => tx.status !== "success" && tx.status !== "failed",
  )

  // Check for newly completed transactions and start auto-collapse timer if needed
  useEffect(() => {
    // If there were active transactions before, but now all are completed
    if (
      hasActiveTransactionsRef.current &&
      !hasActiveTransactions &&
      isTrayExpanded &&
      !trayMinimized
    ) {
      startAutoCollapseTimer()
    }

    // Update the ref for next comparison
    hasActiveTransactionsRef.current = hasActiveTransactions
  }, [hasActiveTransactions, isTrayExpanded, trayMinimized])

  // Handle manual tray toggle with animation
  const toggleTray = () => {
    if (isTrayExpanded) {
      // Animate closing
      setIsAnimating(true)
      setTimeout(() => {
        setIsTrayExpanded(false)
        setTimeout(() => setIsAnimating(false), 300)
      }, 200)
    } else {
      // Open immediately
      setIsTrayExpanded(true)
      setIsAnimating(false)
    }
  }

  // Minimize the entire tray to just show the bell icon
  const minimizeTray = () => {
    setTrayMinimized(true)
  }

  // Restore the tray from minimized state
  const restoreTray = () => {
    setTrayMinimized(false)
    setIsTrayExpanded(true)
  }

  useEffect(() => {
    const handleQueueUpdate = (updatedQueue: TransactionQueueItem[]) => {
      setQueue(updatedQueue)

      // Check for newly completed transactions and start auto-close timers
      updatedQueue.forEach((item) => {
        if ((item.status === "success" || item.status === "failed") && item.endTime) {
          const existingCompletionTime = completionTimesRef.current.get(item.id)

          // If this is a newly completed transaction (not tracked before)
          if (!existingCompletionTime) {
            console.log(
              `[TransactionToastContainer] Transaction completed: ${item.id}, status: ${item.status}`,
            )
            completionTimesRef.current.set(item.id, item.endTime)
            startAutoCloseTimer(item.id)
          }
        } else if (item.status !== "success" && item.status !== "failed") {
          // If transaction is no longer completed (shouldn't happen normally), clear any auto-close timer
          if (completionTimesRef.current.has(item.id)) {
            clearAutoCloseTimer(item.id)
          }
        }
      })

      // If tray is minimized and there are updates with NEW transactions, don't auto-restore
      // Only update the notification count
      if (trayMinimized && updatedQueue.length > 0) {
        const newTransactions = updatedQueue.filter((item) => !visibleToasts.includes(item.id))

        if (newTransactions.length > 0) {
          // Add new transactions to visibleToasts without expanding the tray
          setVisibleToasts((prev) => {
            const newVisibleToasts = [...prev]
            newTransactions.forEach((item) => {
              if (!newVisibleToasts.includes(item.id)) {
                newVisibleToasts.push(item.id)
              }
            })
            return newVisibleToasts
          })
        }
      } else if (!trayMinimized) {
        // Normal behavior for non-minimized tray
        // Ensure we don't have duplicate IDs in visibleToasts
        setVisibleToasts((prev) => {
          const newVisibleToasts = [...prev]

          // Add new items to visibleToasts if they're not already there
          updatedQueue.forEach((item) => {
            if (!newVisibleToasts.includes(item.id)) {
              newVisibleToasts.push(item.id)
              // Expand tray for new items
              setIsTrayExpanded(true)
              setIsAnimating(false) // Ensure animation state is reset
            }
          })

          // Remove toasts that are no longer in the queue
          const filteredVisibleToasts = newVisibleToasts.filter((id) =>
            updatedQueue.some((item) => item.id === id),
          )

          return filteredVisibleToasts
        })
      }
    }

    // Listen for the restoreTray event
    const handleRestoreTray = () => {
      setTrayMinimized(false)
      setIsTrayExpanded(true)
      setIsAnimating(false)
    }

    // Get initial queue
    const initialQueue = transactionQueueService.getQueue()
    if (initialQueue.length > 0) {
      handleQueueUpdate(initialQueue)
    }

    transactionQueueService.on("queueUpdated", handleQueueUpdate)
    transactionQueueService.on("restoreTray", handleRestoreTray)

    return () => {
      transactionQueueService.off("queueUpdated", handleQueueUpdate)
      transactionQueueService.off("restoreTray", handleRestoreTray)
    }
  }, [transactionQueueService, trayMinimized])

  const handleClose = (id: string) => {
    console.log(`[TransactionToastContainer] Closing transaction: ${id}`)

    // Clear any auto-close timer for this transaction
    clearAutoCloseTimer(id)

    setVisibleToasts((prev) => prev.filter((toastId) => toastId !== id))

    //if its completed or failed, remove it from the queue after a delay
    const item = queue.find((item) => item.id === id)
    if (item && (item.status === "success" || item.status === "failed")) {
      setTimeout(() => {
        transactionQueueService.removeFromQueue(id)
      }, 500)
    }
  }

  // Function to close all visible toasts
  const closeAllToasts = () => {
    console.log("[TransactionToastContainer] Closing all toasts")

    // Clear all auto-close timers
    visibleToasts.forEach((id) => {
      clearAutoCloseTimer(id)
    })

    // First hide the toast visually
    setVisibleToasts([])

    // Forcibly minimize the tray
    setTrayMinimized(true)

    // For completed/failed toasts, remove them from the queue after a delay
    // Pending transactions will stay in the queue but won't be shown until the user clicks the bell icon
    visibleToasts.forEach((id) => {
      const item = queue.find((item) => item.id === id)
      if (item && (item.status === "success" || item.status === "failed")) {
        setTimeout(() => {
          transactionQueueService.removeFromQueue(id)
        }, 500)
      }
    })
  }

  // Counter for transaction status
  const successCount = queue.filter((tx) => tx.status === "success").length
  const failedCount = queue.filter((tx) => tx.status === "failed").length
  const pendingCount = queue.filter(
    (tx) => tx.status !== "success" && tx.status !== "failed",
  ).length
  const totalCount = queue.length

  if (trayMinimized || queue.length === 0) {
    return queue.length > 0 ? (
      <div
        className="fixed bottom-4 right-4 z-50 bg-white dark:bg-gray-800 rounded-full p-2 shadow-lg cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-700 transition-all duration-300 ease-in-out"
        onClick={restoreTray}
      >
        <Bell className="w-6 h-6 text-purple-600 dark:text-blue-400" />
        <span className="absolute -top-1 -right-1 bg-purple-600 dark:bg-blue-500 text-white rounded-full w-5 h-5 flex items-center justify-center text-xs">
          {totalCount}
        </span>
        {hasActiveTransactions && (
          <span className="absolute -bottom-1 -left-1 w-3 h-3 bg-purple-600 dark:bg-blue-500 rounded-full animate-pulse"></span>
        )}
      </div>
    ) : null
  }

  return (
    <div className="fixed bottom-4 right-4 z-50 max-w-md w-full">
      {/* Tray header */}
      <div className="bg-white dark:bg-gray-800 rounded-t-lg shadow-lg p-3 flex justify-between items-center border-b border-gray-200 dark:border-gray-700 transition-all duration-300 ease-in-out">
        <div className="flex items-center gap-2">
          {/* <Bell className="w-5 h-5 text-purple-600 dark:text-blue-400" /> */}
          <span className="font-medium text-gray-800 dark:text-gray-200">Transactions</span>
          {hasActiveTransactions && (
            <div className="w-2 h-2 rounded-full bg-purple-600 dark:bg-blue-500 animate-pulse"></div>
          )}
        </div>
        <div className="flex items-center gap-2">
          {pendingCount > 0 && (
            <span className="text-xs px-2 py-1 bg-purple-100 dark:bg-blue-900 text-purple-600 dark:text-blue-300 rounded-full">
              {pendingCount} active
            </span>
          )}
          {successCount > 0 && (
            <span className="text-xs px-2 py-1 bg-green-100 dark:bg-green-900 text-green-600 dark:text-green-300 rounded-full">
              {successCount} success
            </span>
          )}
          {failedCount > 0 && (
            <span className="text-xs px-2 py-1 bg-red-100 dark:bg-red-900 text-red-600 dark:text-red-300 rounded-full">
              {failedCount} failed
            </span>
          )}
          <button
            onClick={toggleTray}
            className="p-1 rounded-full hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
          >
            {isTrayExpanded ? (
              <ChevronDown className="w-4 h-4 text-gray-400 hover:text-gray-500" />
            ) : (
              <ChevronUp className="w-4 h-4 text-gray-400 hover:text-gray-500" />
            )}
          </button>
          <button
            onClick={minimizeTray}
            className="p-1 rounded-full hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
            title="Minimize to icon"
          >
            <Bell className="w-4 h-4 text-gray-400 hover:text-gray-500" />
          </button>
          <button
            onClick={closeAllToasts}
            className="p-1 rounded-full hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
          >
            <X className="w-4 h-4 text-gray-400 hover:text-gray-500" />
          </button>
        </div>
      </div>

      {/* Tray content */}
      <div
        className={`bg-white dark:bg-gray-800 rounded-b-lg shadow-lg overflow-hidden transition-all duration-500 ease-in-out ${
          isTrayExpanded ? "max-h-[50vh]" : "max-h-0"
        }`}
      >
        <div
          className={`overflow-y-auto max-h-[40vh] flex flex-col-reverse gap-2 p-2 transition-opacity duration-300 ease-in-out ${
            isAnimating ? "opacity-0" : "opacity-100"
          }`}
        >
          {visibleToasts.map((id) => {
            const transaction = queue.find((item) => item.id === id)
            if (!transaction) {
              return null
            }

            return (
              <TransactionToast
                key={id}
                transaction={transaction}
                onClose={() => handleClose(id)}
              />
            )
          })}
        </div>
      </div>
    </div>
  )
}
