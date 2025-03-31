import { useEffect, useState, useCallback, useRef } from "react"
import { RefreshCcw, Loader2, SquareArrowOutUpRight, ChevronLeft, ChevronRight, Clock } from "lucide-react"
import { EXPLORER_URL, shortenAddressSm, shortenTxHash } from "src/utils"
import cn from "classnames"
import { CopyIconButton } from "./CopyIconButton"
import { DetailedTransactionStatus, Transaction } from "src/types"
import { AccountStorage, TransactionService } from "src/backend"
import { TransactionQueueService, TransactionQueueItem } from "src/backend/services/TransactionQueueService"
// import { dummyTransactions } from "src/utils/dummyTransaction"

const ITEMS_PER_PAGE = 10

export function Transactions() {
  const [transactionsLoading, setTransactionsLoading] = useState(false)
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [currentPage, setCurrentPage] = useState(1)
  // State to track real-time updates from the queue
  const [tick, setTick] = useState(0)
  // Flag to track if this component is handling transaction updates
  const isActive = useRef(false)

  const totalPages = Math.ceil(transactions.length / ITEMS_PER_PAGE)
  const startIndex = (currentPage - 1) * ITEMS_PER_PAGE
  const endIndex = startIndex + ITEMS_PER_PAGE
  const currentTransactions = [...transactions].reverse().slice(startIndex, endIndex)

  // Initialize and cleanup TransactionService when the component mounts/unmounts
  useEffect(() => {
    console.log("[Transactions] Component mounted - activating transaction service")
    
    // Set the active flag and enable monitoring in TransactionService
    isActive.current = true
    TransactionService.enableMonitoring()
    
    // Force a refresh every second just for the UI timer displays
    const tickInterval = setInterval(() => {
      setTick(prev => prev + 1)
      
      // Since we now have the background service, we only need to 
      // periodically refresh the UI to show updated transaction data
      if (isActive.current) {
        loadTxs()
      }
    }, 1000)
    
    // Set up event listeners for one-off events
    const handleAccountUpdated = () => {
      if (isActive.current) {
        loadTxs()
      }
    };
    
    // Listen for account updates
    window.addEventListener('accountUpdated', handleAccountUpdated);
    
    // Initial load
    loadTxs();
    
    // Cleanup when component unmounts
    return () => {
      console.log("[Transactions] Component unmounted - cleaning up")
      
      // Set the active flag to false and disable monitoring
      isActive.current = false
      TransactionService.disableMonitoring()
      
      // Clear intervals
      clearInterval(tickInterval)
      
      // Remove event listeners
      window.removeEventListener('accountUpdated', handleAccountUpdated);
      
      console.log("[Transactions] Transaction service monitoring disabled")
    }
  }, [])

  // We need to include loadTxs in the dependency array for the above useEffect
  // So define it with useCallback to prevent infinite loops
  const loadTxs = useCallback(async () => {
    // Check if we're already loading to prevent multiple parallel calls
    if (transactionsLoading) {
      console.log("[Transactions] Already loading transactions, skipping")
      return
    }
    
    const currentIndex = AccountStorage.getCurrentIndex()
    if (currentIndex === undefined) {
      console.log("[Transactions] No current account index found")
      return
    }

    setTransactionsLoading(true)
    try {
      const txs = await TransactionService.getTransactions()
      
      // Only log active transactions for debugging, not all of them
      const activeTxs = txs.filter(tx => tx.queueId)
      if (activeTxs.length > 0) {
        console.log("[Transactions] Active transactions:", activeTxs.length)
      }
      
      // Only update state if the transactions have actually changed
      // Use a deeper comparison than JSON.stringify for better performance
      const hasChanged = hasTransactionsChanged(transactions, txs)
      if (hasChanged) {
        console.log("[Transactions] Transaction data changed, updating state")
        setTransactions(txs)
      }
    } catch (error) {
      console.error("[Transactions] Error loading transactions:", error)
    } finally {
      setTransactionsLoading(false)
    }
  }, [transactions, transactionsLoading])
  
  // Helper function to compare transactions more efficiently
  const hasTransactionsChanged = (oldTxs: Transaction[], newTxs: Transaction[]): boolean => {
    if (oldTxs.length !== newTxs.length) return true
    
    // First check for active transactions that might have changed
    for (let i = 0; i < newTxs.length; i++) {
      const newTx = newTxs[i]
      const oldTx = oldTxs[i]
      
      // If this is an active transaction, check if its details changed
      if (newTx.queueId) {
        if (
          oldTx.queueId !== newTx.queueId ||
          oldTx.progress !== newTx.progress ||
          oldTx.status !== newTx.status ||
          oldTx.detailedStatus !== newTx.detailedStatus
        ) {
          return true
        }
      }
    }
    
    // Do a simple check for the rest
    return JSON.stringify(oldTxs) !== JSON.stringify(newTxs)
  }

  // // Only for testing
  // useEffect(() => {
  //   setTransactions([...transactions, ...dummyTransactions])
  // }, [])

  const formatDate = (timestamp: number) => {
    const date = new Date(timestamp)
    return date.toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "numeric",
      hour12: true,
    })
  }

  const formatTime = (ms: number) => {
    const seconds = Math.floor(ms / 1000)
    if (seconds < 60) return `${seconds}s`
    const minutes = Math.floor(seconds / 60)
    const remainingSeconds = seconds % 60
    return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`
  }

  const actionAttribution = (action: string) => {
    const actions = {
      mint: "Minted",
      send: "Sent",
      shield: "Shielded",
      unshield: "Unshielded",
      redeem: "Redeemed",
    }
    return actions[action as keyof typeof actions] || ""
  }

  const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
  
  const getDetailedStatus = (tx: Transaction): string => {
    if (tx.detailedStatus) {
      return capitalize(tx.detailedStatus)
    }
    return capitalize(tx.status)
  }

  const getStatusClassname = (tx: Transaction) => {
    // For transactions in progress, use the detailed status
    const baseClass = "text-sm font-medium"
    
    if (tx.queueId && tx.detailedStatus && tx.detailedStatus !== "success" && tx.detailedStatus !== "failed") {
      // Make active transactions stand out with a background color
      return cn(baseClass, "text-yellow-800 dark:text-yellow-200 bg-yellow-100 dark:bg-yellow-900/30 px-2 py-0.5 rounded")
    }
    
    // For completed transactions, use the main status
    return cn(
      baseClass,
      {
        success: "text-green-600 dark:text-green-400",
        failed: "text-red-600 dark:text-red-400",
        pending: "text-yellow-600 dark:text-yellow-400",
      }[tx.status] || "text-yellow-600 dark:text-yellow-400",
    )
  }

  // Calculate the time elapsed for active transactions
  const getTimeInfo = (tx: Transaction) => {
    // Force re-render with tick
    const currentTick = tick;

    if (!tx.queueId || !tx.startTime) {
      return formatDate(tx.timestamp)
    }
    
    // If the transaction is completed, show the completion time
    if (tx.status === "success" || tx.status === "failed") {
      return formatDate(tx.timestamp)
    }
    
    // Calculate time elapsed for active transactions
    const timeElapsed = Date.now() - tx.startTime
    
    // Calculate estimated time remaining if available
    const estimatedRemaining = tx.estimatedDuration 
      ? Math.max(0, tx.estimatedDuration - timeElapsed) 
      : undefined
    
    return (
      <div className="flex items-center gap-1 text-yellow-700 dark:text-yellow-300 font-medium">
        <Clock className="w-3.5 h-3.5" />
        <span>
          {formatTime(timeElapsed)}
          {estimatedRemaining !== undefined && 
           ` (~ ${formatTime(estimatedRemaining)} left)`}
        </span>
      </div>
    )
  }

  const goToNextPage = () => {
    if (currentPage < totalPages) {
      setCurrentPage(currentPage + 1)
    }
  }

  const goToPrevPage = () => {
    if (currentPage > 1) {
      setCurrentPage(currentPage - 1)
    }
  }

  return (
    <div className="p-6">
      <h1 className="text-2xl font-semibold text-gray-800 dark:text-gray-200 mb-6">Transactions</h1>
      <div className="w-full bg-white dark:bg-gray-900 rounded-lg p-4">
        <div className="flex items-end justify-between mb-4">
          <p></p>
          <div className="flex items-center space-x-2">
            <div className="flex items-center space-x-2 bg-gray-100 dark:bg-gray-800 rounded-md h-7">
              <button
                onClick={goToPrevPage}
                disabled={currentPage === 1}
                className="px-1.5 h-full text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-xs text-gray-700 dark:text-gray-300">
                Page {currentPage} of {totalPages || 1}
              </span>
              <button
                onClick={goToNextPage}
                disabled={currentPage === totalPages || totalPages === 0}
                className="px-1.5 h-full text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            <div className="group relative">
              <button
                onClick={() => loadTxs()}
                className="px-3 py-1 text-sm font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/50 rounded-md hover:bg-blue-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap h-7"
              >
                {transactionsLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <RefreshCcw className="w-4 h-4" />
                )}
              </button>
              <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                Refresh
              </span>
            </div>
          </div>
        </div>
        <div className="space-y-4 border-t border-gray-200 dark:border-gray-700 pt-3">
          {currentTransactions.map((tx, index) => (
            <div
              key={index}
              className="py-2 px-4 border-b border-gray-200 dark:border-gray-700 last:border-b-0"
            >
              <div className="flex justify-between items-center">
                <div className="flex flex-col justify-between h-full space-y-2">
                  <div className="flex items-center space-x-2">
                    <span className="font-semibold text-gray-800 dark:text-gray-200">
                      {tx.action ? "Token " + capitalize(tx.action) : "Contract Call"}
                    </span>
                  </div>
                  <div className="flex items-center space-x-2 text-sm text-gray-600 dark:text-gray-400">
                    <span>Tx Hash: {tx.txHash && shortenTxHash(tx.txHash)}</span>
                    <CopyIconButton text={tx.txHash ?? ""} size={4} />
                    <a
                      href={`${EXPLORER_URL}${tx.txHash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors"
                    >
                      <SquareArrowOutUpRight className="w-4 h-4" />
                    </a>
                  </div>
                </div>
                {tx.action && tx.token && (
                  <div className="flex hidden md:flex flex-col justify-between items-center h-full space-y-2">
                    <div className="flex items-center gap-2">
                      <img src={tx.token.logo} alt="logo" className="w-4 h-4" />
                      <div className="text-md font-medium text-center text-gray-800 dark:text-gray-200">
                        {tx.token.amount} {tx.token.symbol}
                        <br />
                      </div>
                    </div>
                    <div className="text-sm font-medium text-center text-gray-500 dark:text-gray-400">
                      {tx.to && ` ${actionAttribution(tx.action)} to ${shortenAddressSm(tx.to)}`}
                    </div>
                  </div>
                )}
                <div className="flex flex-col justify-between items-end h-full space-y-2">
                  <div className={getStatusClassname(tx)}>
                    {getDetailedStatus(tx)}
                  </div>
                  <div className="hidden sm:block text-sm text-gray-500 dark:text-gray-400">
                    {getTimeInfo(tx)}
                  </div>
                </div>
              </div>
              
              {/* Add progress bar for active transactions */}
              {tx.queueId && tx.progress !== undefined && 
                tx.status !== "success" && tx.status !== "failed" && (
                <div className="mt-2">
                  <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2.5">
                    <div 
                      className="bg-yellow-500 dark:bg-yellow-600 h-2.5 rounded-full transition-all duration-300 ease-in-out"
                      style={{ width: `${tx.progress}%` }}
                    ></div>
                  </div>
                  <div className="text-xs text-right mt-0.5 text-gray-600 dark:text-gray-400">
                    {tx.progress}% complete
                  </div>
                </div>
              )}
              
              {/* Show error message if transaction failed */}
              {tx.error && (
                <div className="mt-1 text-xs text-red-600 dark:text-red-400">
                  Error: {tx.error}
                </div>
              )}
            </div>
          ))}

          {transactions.length === 0 && (
            <div className="py-5 items-center text-center space-y-4">
              {transactionsLoading ? (
                <>
                  <h2 className="text-gray-800 dark:text-gray-200">Loading transactions...</h2>
                  <Loader2 className="w-5 h-5 animate-spin mx-auto text-gray-800 dark:text-gray-200" />
                </>
              ) : (
                <>
                  <h2 className="text-gray-800 dark:text-gray-200">No transactions found</h2>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
