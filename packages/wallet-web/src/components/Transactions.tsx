import { useEffect, useState, useCallback, useRef } from "react"
import { RefreshCcw, Loader2, SquareArrowOutUpRight, ChevronLeft, ChevronRight, Clock, Eye, EyeOff, ArrowRightLeft, CheckCircle, XCircle, Filter, Share2, MoreVertical, Copy, RefreshCw, ArrowDown } from "lucide-react"
import { EXPLORER_URL, shortenAddressSm, shortenTxHash } from "src/utils"
import cn from "classnames"
import { CopyIconButton } from "./CopyIconButton"
import { DetailedTransactionStatus, Transaction } from "src/types"
import { AccountStorage, TransactionService } from "src/backend"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { RegeneratePaylink } from "./PayToEmail/RegeneratePaylink"
import { RefundDeposit } from "./PayToEmail/RefundDeposit"
// import { dummyTransactions } from "src/utils/dummyTransaction"

const ITEMS_PER_PAGE = 10

export function Transactions() {
  const [transactionsLoading, setTransactionsLoading] = useState(false)
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [currentPage, setCurrentPage] = useState(1)
  const [filter, setFilter] = useState<string>("all")
  // Flag to track if this component is handling transaction updates
  const isActive = useRef(false)
  // State for the payment link popup
  const [selectedTransaction, setSelectedTransaction] = useState<Transaction | null>(null)
  const [showPaylinkPopup, setShowPaylinkPopup] = useState(false)
  const [showRefundPopup, setShowRefundPopup] = useState(false)
  // State for copy notification
  const [showCopyNotification, setShowCopyNotification] = useState(false)

  const totalPages = Math.ceil(transactions.length / ITEMS_PER_PAGE)
  const startIndex = (currentPage - 1) * ITEMS_PER_PAGE
  const endIndex = startIndex + ITEMS_PER_PAGE
  // Filter transactions - include those with token information, those that are in progress, and email registry transactions
  const filteredTransactions = transactions.filter(tx => {
    // Basic filtering for valid transactions
    const isValidTx = tx.token !== null || tx.queueId || tx.emailRegistryAction || tx.emailPaymentAction
    
    // Apply type filter
    if (filter === "all") return isValidTx
    if (filter === "token") return tx.token !== null && !tx.emailPaymentAction && !tx.emailRegistryAction
    if (filter === "email-payment") return tx.emailPaymentAction !== undefined
    if (filter === "email-registry") return tx.emailRegistryAction !== undefined
    if (filter === "contract") return isValidTx && !tx.token && !tx.emailPaymentAction && !tx.emailRegistryAction
    
    return isValidTx
  })
  const currentTransactions = [...filteredTransactions].reverse().slice(startIndex, endIndex)

  // When filter changes, reset to first page
  useEffect(() => {
    setCurrentPage(1)
  }, [filter])

  // We use useCallback to define loadTxs to prevent it from changing on each render
  const loadTxs = useCallback(async () => {
    const currentIndex = AccountStorage.getCurrentIndex()
    if (currentIndex === undefined) return

    setTransactionsLoading(true)
    try {
      const txs = await TransactionService.getTransactions()
      setTransactions(txs)
    } catch (error) {
      console.error("[Transactions] Error loading transactions:", error)
    } finally {
      setTransactionsLoading(false)
    }
  }, [])

  useEffect(() => {
    // Enable transaction monitoring when component mounts
    isActive.current = true
    TransactionService.enableMonitoring()
    
    // Set up interval to refresh transactions
    const refreshInterval = setInterval(() => {
      if (isActive.current) {
        loadTxs()
      }
    }, 2000) // Refresh every 2 seconds to show status updates
    
    // Set up listeners for transaction updates
    const handleQueueUpdate = () => {
      if (isActive.current) {
        loadTxs()
      }
    }
    
    // Listen for queue updates to show real-time progress
    const queueService = TransactionQueueService.getInstance()
    queueService.on('queueUpdated', handleQueueUpdate)
    
    // Initial load
    loadTxs()
    
    // Cleanup when component unmounts
    return () => {
      isActive.current = false
      TransactionService.disableMonitoring()
      clearInterval(refreshInterval)
      queueService.off('queueUpdated', handleQueueUpdate)
    }
  }, [loadTxs])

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
      "Pay To Email": "Email Payment to",
      "Claim With Email": "Claimed Email Payment from",
      "Claim Back": "Reclaimed Email Payment from"
    }
    return actions[action as keyof typeof actions] || ""
  }

  const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

  // Get the appropriate status text to display
  const getStatusText = (tx: Transaction): string => {
    // If it's a pending transaction with a detailed status, show the detailed status
    if (tx.status === "pending" && tx.detailedStatus) {
      return capitalize(tx.detailedStatus)
    }
    // Otherwise use the main status
    return capitalize(tx.status)
  }

  // Add function to get status icon for pending transactions
  const getStatusIcon = (tx: Transaction) => {
    if (tx.status === "pending") {
      if (tx.detailedStatus && tx.detailedStatus !== "success" && tx.detailedStatus !== "failed") {
        return <Loader2 className="w-3.5 h-3.5 text-blue-500 dark:text-blue-400 animate-spin mr-1" />
      }
      return null
    }
    if (tx.status === "success") {
      return <CheckCircle className="w-3.5 h-3.5 text-green-500 dark:text-green-400 mr-1" />
    }
    if (tx.status === "failed") {
      return <XCircle className="w-3.5 h-3.5 text-red-500 dark:text-red-400 mr-1" />
    }
    return null
  }

  // Get the appropriate status class
  const getStatusClassname = (tx: Transaction) => {
    const baseClass = "text-sm flex items-center"
    
    // For in-progress transactions, use blue background to make them stand out
    if (tx.queueId && tx.status === "pending" && tx.detailedStatus) {
      // Different colors for different stages
      const stageColors = {
        pending: "text-yellow-800 dark:text-yellow-200 bg-yellow-100 dark:bg-yellow-900/30",
        signing: "text-blue-800 dark:text-blue-200 bg-blue-100 dark:bg-blue-900/30",
        proving: "text-indigo-800 dark:text-indigo-200 bg-indigo-100 dark:bg-indigo-900/30",
        simulating: "text-purple-800 dark:text-purple-200 bg-purple-100 dark:bg-purple-900/30",
        sending: "text-cyan-800 dark:text-cyan-200 bg-cyan-100 dark:bg-cyan-900/30",
      }
      
      return cn(baseClass, stageColors[tx.detailedStatus as keyof typeof stageColors] || "text-blue-800 dark:text-blue-200 bg-blue-100 dark:bg-blue-900/30", "px-2 py-0.5 rounded")
    }
    
    // For completed transactions, use the original styling
    return cn(
      baseClass,
      {
        success: "text-green-600 dark:text-green-400",
        failed: "text-red-600 dark:text-red-400",
        pending: "text-yellow-600 dark:text-yellow-400",
      }[tx.status] || "text-yellow-600 dark:text-yellow-400",
    )
  }
  
  // Get the time/date info to display
  const getTimeInfo = (tx: Transaction) => {
    // For active transactions, show elapsed time
    if (tx.queueId && tx.startTime) {
      const timeElapsed = Date.now() - tx.startTime
      const estimatedRemaining = tx.estimatedDuration 
        ? Math.max(0, tx.estimatedDuration - timeElapsed)
        : undefined
      
      return (
        <div className="flex items-center gap-1 text-blue-700 dark:text-blue-400">
          <Clock className="w-3.5 h-3.5" />
          <span>
            {formatTime(timeElapsed)}
            {estimatedRemaining && ` (~ ${formatTime(estimatedRemaining)} left)`}
          </span>
        </div>
      )
    }
    
    // For completed transactions, show the date
    return formatDate(tx.timestamp)
  }

  // Handle click on regenerate payment link button
  const handleRegeneratePaylinkClick = (tx: Transaction) => {
    setSelectedTransaction(tx)
    setShowPaylinkPopup(true)
  }

  // Handle click on refund payment button
  const handleRefundPaymentClick = (tx: Transaction) => {
    console.log("[Transactions] Refund payment clicked for transaction:", {
      txHash: tx.txHash,
      emailPaymentAction: tx.emailPaymentAction,
      to: tx.to,
      escrowSecret: tx.escrowSecret ? "exists" : "missing",
      kernelAccountAddress: tx.kernelAccountAddress ? "exists" : "missing",
      partialAddress: tx.partialAddress ? "exists" : "missing"
    });
    
    // Verify required fields exist
    if (!tx.escrowSecret) {
      console.error("[Transactions] Cannot refund payment: missing escrow secret");
      alert("Cannot refund payment: missing escrow secret");
      return;
    }
    
    if (!tx.kernelAccountAddress) {
      console.error("[Transactions] Cannot refund payment: missing kernel account address");
      alert("Cannot refund payment: missing kernel account address");
      return;
    }
    
    if (!tx.partialAddress) {
      console.error("[Transactions] Cannot refund payment: missing partial address");
      alert("Cannot refund payment: missing partial address");
      return;
    }
    
    if (!tx.to) {
      console.error("[Transactions] Cannot refund payment: missing recipient (to field)");
      alert("Cannot refund payment: missing recipient information");
      return;
    }
    
    // Store transaction details in a local copy to keep modal data stable
    const refundTransaction = {
      txHash: tx.txHash,
      to: tx.to,
      escrowSecret: tx.escrowSecret,
      kernelAccountAddress: tx.kernelAccountAddress,
      partialAddress: tx.partialAddress,
      tokenInfo: tx.token
    };
    
    // Save refund data first
    localStorage.setItem('refund_transaction_data', JSON.stringify(refundTransaction));
    console.log("[Transactions] Saved refund data to localStorage");
    
    // Then show the popup (do this after storing data to prevent race conditions)
    setShowRefundPopup(true);
    
    console.log("[Transactions] Opening refund popup for transaction:", tx.txHash);
  }

  // Reset selected transaction and close popups
  const resetPopups = () => {
    setSelectedTransaction(null)
    setShowPaylinkPopup(false)
    setShowRefundPopup(false)
  }

  // Handler for successful refund
  const handleRefundSuccess = () => {
    localStorage.removeItem('refund_transaction_data');
    setShowRefundPopup(false);
    loadTxs(); // Refresh the transactions list
    console.log("[Transactions] Refund successful, refreshing transaction list");
  }
  
  // Handler for cancelling the refund
  const handleRefundCancel = () => {
    console.log("[Transactions] RefundDeposit cancel clicked, closing modal");
    localStorage.removeItem('refund_transaction_data');
    setShowRefundPopup(false);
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

  // Determine the visibility type of a transaction based on action
  const getVisibilityType = (action?: string) => {
    if (!action) return null;
    
    switch (action) {
      case 'shield':
        // Shield actions move to private state
        return { type: 'private', icon: EyeOff, label: 'Private', color: 'text-indigo-500 dark:text-indigo-400' };
      case 'unshield':
        // Unshield actions move to public state
        return { type: 'public', icon: Eye, label: 'Public', color: 'text-emerald-500 dark:text-emerald-400' };
      default:
        // For other actions, don't assume public or private state
        // Let the UI reflect the transaction without a privacy indicator
        return null;
    }
  };

  // Add effect to close menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      // Check if clicking outside dropdown
      if (selectedTransaction && 
          !(event.target as Element).closest('.email-action-dropdown') &&
          !(event.target as Element).closest('.dropdown-trigger')) {
        setSelectedTransaction(null);
      }
    };

    // Add document level event listener
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [selectedTransaction]);

  // Check if a transaction is an email payment that can have a link regenerated
  const canRegeneratePaylink = (tx: Transaction): boolean => {
    return (
      tx.emailPaymentAction === "Pay To Email" && 
      tx.status === "success" &&
      !!tx.escrowSecret && 
      !!tx.kernelAccountAddress && 
      !!tx.partialAddress
    )
  }

  // Function to handle copying with toast notification
  const handleCopyPaylink = (link: string) => {
    navigator.clipboard.writeText(link)
    setSelectedTransaction(null)
    setShowCopyNotification(true)
    
    // Auto-dismiss after 3 seconds
    setTimeout(() => {
      setShowCopyNotification(false)
    }, 3000)
  }

  // Add effect to log modal state changes
  useEffect(() => {
    if (showRefundPopup) {
      const savedRefundData = localStorage.getItem('refund_transaction_data');
      console.log("[Transactions] RefundDeposit modal opened, stored data exists:", !!savedRefundData);
      
      // If modal is shown but no refund data exists, close the modal
      if (!savedRefundData) {
        console.log("[Transactions] Modal is open but no refund data exists, closing modal");
        setShowRefundPopup(false);
      }
    } else {
      console.log("[Transactions] RefundDeposit modal closed or not showing");
    }
  }, [showRefundPopup]); // Only depend on showRefundPopup, not selectedTransaction

  return (
    <div className="p-6">
      <h1 className="text-2xl font-semibold text-gray-800 dark:text-gray-200 mb-6">Transactions</h1>
      <div className="w-full bg-white dark:bg-gray-900 rounded-lg p-4">
        <div className="flex items-end justify-between mb-4">
          <div className="flex items-center space-x-2">
            <div className="relative group">
              <div className="flex items-center h-7 px-2 bg-gray-100 dark:bg-gray-800 rounded-md cursor-pointer">
                <Filter className="w-3.5 h-3.5 text-gray-600 dark:text-gray-400 mr-1" />
                <select
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  className="text-xs appearance-none bg-transparent text-gray-700 dark:text-gray-300 pr-6 cursor-pointer focus:outline-none"
                >
                  <option value="all">All Transactions</option>
                  <option value="token">Token Transfers</option>
                  <option value="email-payment">Email Payments</option>
                  <option value="email-registry">Email Registry</option>
                  <option value="contract">Contract Interactions</option>
                </select>
                <ChevronRight className="w-3.5 h-3.5 absolute right-1 top-1/2 -translate-y-1/2 transform rotate-90 text-gray-500 dark:text-gray-400 pointer-events-none" />
              </div>
              <span className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-2 py-1 text-xs font-medium text-white bg-gray-900 dark:bg-gray-700 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-300 whitespace-nowrap">
                Filter transactions
              </span>
            </div>
          </div>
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
                      {tx.emailPaymentAction 
                        ? tx.emailPaymentAction  // Just display the action name directly
                        : tx.emailRegistryAction
                        ? tx.emailRegistryAction  // Display email registry action
                        : tx.token 
                          ? `Token ${capitalize(tx.action || "transfer")}` 
                          : (tx.description || (tx.queueId ? "Transaction Processing" : "Contract Interaction"))
                      }
                    </span>
                    {/* Add badge for email payments */}
                    {tx.emailPaymentAction && (
                      <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-purple-100 dark:bg-blue-900/30 text-purple-800 dark:text-blue-300">
                        Email Payment
                      </span>
                    )}
                    {/* Add badge for email registry actions */}
                    {tx.emailRegistryAction && (
                      <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-teal-100 dark:bg-teal-900/30 text-teal-800 dark:text-teal-300">
                        Email Registry
                      </span>
                    )}
                  </div>
                  <div className="flex items-center space-x-2 text-sm text-gray-600 dark:text-gray-400">
                    <span>Tx Hash: {tx.txHash ? shortenTxHash(tx.txHash) : "Pending..."}</span>
                    {tx.txHash && (
                      <>
                        <CopyIconButton text={tx.txHash} size={4} />
                        <a
                          href={`${EXPLORER_URL}${tx.txHash}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 transition-colors"
                        >
                          <SquareArrowOutUpRight className="w-4 h-4" />
                        </a>
                      </>
                    )}
                  </div>
                </div>
                <div className="flex hidden md:flex flex-col justify-between items-center h-full space-y-2">
                  {tx.token ? (
                    <>
                      <div className="flex items-center gap-2">
                        <img src={tx.token.logo} alt="logo" className="w-4 h-4" />
                        <div className="text-md font-medium text-center text-gray-800 dark:text-gray-200">
                          {tx.token.amount} {tx.token.symbol}
                        </div>
                      </div>
                      <div className="text-sm font-medium text-center text-gray-500 dark:text-gray-400">
                        {tx.to && tx.emailPaymentAction 
                          ? `${tx.emailPaymentAction === "Pay To Email" ? "Email Payment to" : 
                               tx.emailPaymentAction === "Claim With Email" ? "Claimed Email Payment from" : 
                               tx.emailPaymentAction === "Claim Back" ? "Reclaimed Payment from Email" :
                               "Reclaimed Email Payment from"} ${shortenAddressSm(tx.to)}`
                          : tx.to && tx.emailRegistryAction
                          ? `${tx.emailRegistryAction} for ${tx.to}` // Show email address for registry actions
                          : tx.to && tx.action 
                            ? `${actionAttribution(tx.action)} to ${shortenAddressSm(tx.to)}`
                            : null
                        }
                      </div>
                    </>
                  ) : tx.emailPaymentAction ? (
                    <div className="flex items-center justify-center h-full">
                      <div className="text-sm font-medium text-center text-gray-500 dark:text-gray-400">
                        {tx.to 
                          ? `${tx.emailPaymentAction === "Pay To Email" ? "Email Payment to" : 
                               tx.emailPaymentAction === "Claim With Email" ? "Claimed Email Payment from" : 
                               tx.emailPaymentAction === "Claim Back" ? "Reclaimed Payment from Email" :
                               "Reclaimed Email Payment from"} ${shortenAddressSm(tx.to)}`
                          : `${tx.emailPaymentAction}`
                        }
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-center h-full">
                      <div className="text-sm font-medium text-center text-gray-500 dark:text-gray-400">
                        {tx.description 
                          ? tx.description 
                          : (tx.queueId ? "Transaction in progress" : "No token data")}
                      </div>
                    </div>
                  )}
                </div>
                <div className="flex flex-col justify-between items-end h-full space-y-2">
                  <div className="flex items-center space-x-2">
                    
                    
                    {/* Add actions dropdown for email payments */}
                    {canRegeneratePaylink(tx) && (
                      <div className="relative group email-action-dropdown">
                        <button
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setSelectedTransaction(tx === selectedTransaction ? null : tx);
                          }}
                          className="ml-2 p-1.5 text-white dark:text-white bg-purple-600 dark:bg-blue-600 hover:bg-purple-700 dark:hover:bg-blue-700 rounded flex items-center space-x-1 shadow-sm transition-colors dropdown-trigger"
                          title="Email payment options"
                        >
                          <Share2 className="w-3.5 h-3.5 mr-1" />
                          <span className="text-xs font-medium">Payment Link</span>
                        </button>
                        
                        {selectedTransaction === tx && (
                          <div 
                            className="absolute right-0 mt-1 w-56 bg-white dark:bg-gray-800 shadow-xl rounded-md py-1 z-[999] border border-gray-200 dark:border-gray-700 email-action-dropdown"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRegeneratePaylinkClick(tx);
                              }}
                              className="flex items-center w-full px-4 py-2 text-sm text-left text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                            >
                              <Share2 className="mr-2 h-4 w-4 text-purple-600 dark:text-blue-400" />
                              Regenerate payment link
                            </button>
                            
                            {tx.paylink && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleCopyPaylink(tx.paylink || '');
                                }}
                                className="flex items-center w-full px-4 py-2 text-sm text-left text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                              >
                                <Copy className="mr-2 h-4 w-4 text-gray-600 dark:text-gray-400" />
                                Copy existing link
                              </button>
                            )}
                            
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                console.log("[Transactions] Refund payment button clicked in dropdown", {
                                  txHash: tx.txHash,
                                  hasEscrowSecret: !!tx.escrowSecret,
                                  hasPartialAddress: !!tx.partialAddress,
                                  hasKernelAccountAddress: !!tx.kernelAccountAddress,
                                });
                                handleRefundPaymentClick(tx);
                              }}
                              className="flex items-center w-full px-4 py-2 text-sm text-left text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                            >
                              <ArrowDown className="mr-2 h-4 w-4 text-red-600 dark:text-red-400" />
                              Refund payment
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    <div className={getStatusClassname(tx)}>
                      {getStatusIcon(tx)}
                      {getStatusText(tx)}
                    </div>
                  </div>
                  <div className="hidden sm:block text-sm text-gray-500 dark:text-gray-400">
                    {getTimeInfo(tx)}
                  </div>
                </div>
              </div>
              
              {/* Add progress bar for active transactions */}
              {tx.queueId && tx.progress !== undefined && tx.status === "pending" && (
                <div className="mt-2">
                  <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2.5">
                    <div 
                      className="bg-blue-500 dark:bg-blue-600 h-2.5 rounded-full transition-all duration-300 ease-in-out"
                      style={{ width: `${tx.progress}%` }}
                    ></div>
                  </div>
                  <div className="flex justify-between items-center mt-0.5">
                    <div className="text-xs text-gray-600 dark:text-gray-400">
                      {tx.detailedStatus === "signing" && "Signing transaction with your keys..."}
                      {tx.detailedStatus === "proving" && "Generating zero-knowledge proof..."}
                      {tx.detailedStatus === "simulating" && "Simulating transaction execution..."}
                      {tx.detailedStatus === "sending" && "Sending transaction to the network..."}
                      {(!tx.detailedStatus || tx.detailedStatus === "pending") && "Preparing transaction..."}
                    </div>
                    <div className="text-xs text-right text-gray-600 dark:text-gray-400">
                      {tx.progress}% complete
                    </div>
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

          {filteredTransactions.length === 0 && (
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

      {/* Regenerate Payment Link Modal */}
      {showPaylinkPopup && selectedTransaction && (
        <RegeneratePaylink 
          transaction={selectedTransaction} 
          onClose={() => setShowPaylinkPopup(false)} 
        />
      )}
      
      {/* Refund Payment Modal */}
      {showRefundPopup && (
        <div className="z-[9999]">
          {(() => {
            // Get saved refund transaction data
            const savedRefundData = localStorage.getItem('refund_transaction_data');
            if (!savedRefundData) {
              console.error("[Transactions] No refund transaction data found in localStorage");
              return null;
            }
            
            try {
              const refundData = JSON.parse(savedRefundData);
              
              
              return (
                <RefundDeposit
                  emailHash={refundData.to || ''}
                  escrowSecret={refundData.escrowSecret}
                  kernelAccountAddress={refundData.kernelAccountAddress}
                  partialAddress={refundData.partialAddress}
                  tokenInfo={refundData.tokenInfo}
                  onSuccess={() => {
                    handleRefundSuccess();
                  }}
                  onCancel={() => {
                    handleRefundCancel();
                  }}
                />
              );
            } catch (error) {
              console.error("[Transactions] Error parsing refund data:", error);
              return null;
            }
          })()}
        </div>
      )}

      {/* Toast notification for copy action */}
      {showCopyNotification && (
        <div className="fixed bottom-4 right-4 bg-green-50 dark:bg-green-900/30 text-green-800 dark:text-green-200 px-4 py-3 rounded-lg shadow-lg border border-green-200 dark:border-green-800 flex items-center z-[9999] animate-fadeIn">
          <CheckCircle className="w-5 h-5 mr-2 text-green-600 dark:text-green-400" />
          <span>Payment link copied to clipboard!</span>
        </div>
      )}
    </div>
  )
}