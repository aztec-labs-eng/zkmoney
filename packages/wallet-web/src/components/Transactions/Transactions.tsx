import { useEffect, useState, useCallback, useRef } from "react"
import { AccountStorage, TransactionService } from "src/backend"
import { TransactionQueueService } from "src/backend/services/TransactionQueueService"
import { Transaction, EmailPaymentTransaction } from "src/types"
import { RegeneratePaylink } from "../PayToEmail/RegeneratePaylink"
import { RefundDeposit } from "../PayToEmail/RefundDeposit"
import { FilterToolbar } from "./FilterToolbar"
import { TransactionList } from "./TransactionList"
import { CopyNotification } from "./CopyNotification"
import { ITEMS_PER_PAGE, filterTransactions, canRegeneratePaylink } from "./utils"

export function Transactions() {
  // State for transactions and loading
  const [transactionsLoading, setTransactionsLoading] = useState(false)
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [currentPage, setCurrentPage] = useState(1)
  const [mainFilter, setMainFilter] = useState<string>("all")
  const [subFilter, setSubFilter] = useState<string>("all")
  const [statusFilter, setStatusFilter] = useState<string>("all")

  // Flag to track if this component is handling transaction updates
  const isActive = useRef(false)

  // State for the payment link popup and refund popup
  const [selectedTransaction, setSelectedTransaction] = useState<Transaction | null>(null)
  const [showPaylinkPopup, setShowPaylinkPopup] = useState(false)
  const [showRefundPopup, setShowRefundPopup] = useState(false)

  // State for copy notification
  const [showCopyNotification, setShowCopyNotification] = useState(false)

  // Combine main and sub filters into a single filter string
  const getCombinedFilter = () => {
    if (mainFilter === "all") return "all"
    if (mainFilter === "transactions") {
      return subFilter === "all" ? "transactions-all" : subFilter
    }
    if (mainFilter === "actions") {
      return subFilter === "all" ? "actions-all" : subFilter
    }
    return "all"
  }

  const combinedFilter = getCombinedFilter()

  // Apply both type and status filters
  const getFilteredTransactions = () => {
    let filtered = filterTransactions(transactions, combinedFilter)

    // Apply status filter
    if (statusFilter !== "all") {
      filtered = filtered.filter((tx) => tx.status === statusFilter)
    }

    return filtered
  }

  // Calculate pagination values
  const filteredTransactions = getFilteredTransactions()
  const totalPages = Math.ceil(filteredTransactions.length / ITEMS_PER_PAGE)
  const startIndex = (currentPage - 1) * ITEMS_PER_PAGE
  const endIndex = startIndex + ITEMS_PER_PAGE
  const currentTransactions = [...filteredTransactions].reverse().slice(startIndex, endIndex)
  // When filters change, reset to first page
  useEffect(() => {
    setCurrentPage(1)
  }, [mainFilter, subFilter, statusFilter])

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

  // Q: loadTxs in handleQueueUpdate is necessary when loadTxs is called in every 2 seconds?
  useEffect(() => {
    // Enable transaction monitoring when component mounts
    isActive.current = true
    // TransactionService.enableMonitoring()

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
    queueService.on("queueUpdated", handleQueueUpdate)

    // Initial load
    loadTxs()

    // Cleanup when component unmounts
    return () => {
      isActive.current = false
      // TransactionService.disableMonitoring()
      clearInterval(refreshInterval)
      queueService.off("queueUpdated", handleQueueUpdate)
    }
  }, [loadTxs])

  // Add effect to listen for account updates
  useEffect(() => {
    const handleAccountUpdate = () => {
      if (isActive.current) {
        loadTxs()
      }
    }

    // Listen for account update events
    window.addEventListener("accountUpdated", handleAccountUpdate)

    return () => {
      window.removeEventListener("accountUpdated", handleAccountUpdate)
    }
  }, [loadTxs])

  // Pagination handlers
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

  // Handle click on regenerate payment link button
  const handleRegeneratePaylinkClick = (tx: Transaction) => {
    console.log("[Transactions] Opening regenerate paylink modal for transaction:", tx.txHash)

    // First check if it's an EmailPaymentTransaction
    if (!("emailPaymentAction" in tx)) {
      console.error("[Transactions] Cannot regenerate paylink: not an email payment transaction")
      alert("Cannot regenerate payment link: invalid transaction type")
      return
    }

    // Now TypeScript knows tx is an EmailPaymentTransaction
    const emailTx = tx as EmailPaymentTransaction

    // Verify required fields exist
    if (!emailTx.escrowSecret) {
      console.error("[Transactions] Cannot regenerate paylink: missing escrow secret")
      alert("Cannot regenerate payment link: missing escrow secret")
      return
    }

    if (!emailTx.obsidionAccountAddress) {
      console.error("[Transactions] Cannot regenerate paylink: missing obsidion account address")
      alert("Cannot regenerate payment link: missing obsidion account address")
      return
    }

    if (!emailTx.partialAddress) {
      console.error("[Transactions] Cannot regenerate paylink: missing partial address")
      alert("Cannot regenerate payment link: missing partial address")
      return
    }

    // Use the transaction directly - no need to update selectedTransaction if we're showing the modal right away
    setSelectedTransaction(tx)
    setShowPaylinkPopup(true)
  }

  // Handle click on refund payment button
  const handleRefundPaymentClick = (tx: Transaction) => {
    // First check if it's an EmailPaymentTransaction
    if (!("emailPaymentAction" in tx)) {
      console.error("[Transactions] Cannot refund payment: not an email payment transaction")
      alert("Cannot refund payment: invalid transaction type")
      return
    }

    // Now TypeScript knows tx is an EmailPaymentTransaction
    const emailTx = tx as EmailPaymentTransaction

    console.log("[Transactions] Refund payment clicked for transaction:", {
      txHash: tx.txHash,
      emailPaymentAction: emailTx.emailPaymentAction,
      to: emailTx.to,
      escrowSecret: emailTx.escrowSecret ? "exists" : "missing",
      obsidionAccountAddress: emailTx.obsidionAccountAddress ? "exists" : "missing",
      partialAddress: emailTx.partialAddress ? "exists" : "missing",
    })

    // Verify required fields exist
    if (!emailTx.escrowSecret) {
      console.error("[Transactions] Cannot refund payment: missing escrow secret")
      alert("Cannot refund payment: missing escrow secret")
      return
    }

    if (!emailTx.obsidionAccountAddress) {
      console.error("[Transactions] Cannot refund payment: missing obsidion account address")
      alert("Cannot refund payment: missing obsidion account address")
      return
    }

    if (!emailTx.partialAddress) {
      console.error("[Transactions] Cannot refund payment: missing partial address")
      alert("Cannot refund payment: missing partial address")
      return
    }

    if (!emailTx.to) {
      console.error("[Transactions] Cannot refund payment: missing recipient (to field)")
      alert("Cannot refund payment: missing recipient information")
      return
    }

    // Store transaction details in a local copy to keep modal data stable
    const refundTransaction = {
      txHash: tx.txHash,
      to: emailTx.to,
      escrowSecret: emailTx.escrowSecret,
      obsidionAccountAddress: emailTx.obsidionAccountAddress,
      partialAddress: emailTx.partialAddress,
      tokenInfo: "token" in tx ? tx.token : null,
    }

    // Save refund data first
    localStorage.setItem("refund_transaction_data", JSON.stringify(refundTransaction))
    console.log("[Transactions] Saved refund data to localStorage")

    // Then show the popup (do this after storing data to prevent race conditions)
    setShowRefundPopup(true)

    console.log("[Transactions] Opening refund popup for transaction:", tx.txHash)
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

  // Handler for successful refund
  const handleRefundSuccess = () => {
    localStorage.removeItem("refund_transaction_data")
    setShowRefundPopup(false)
    loadTxs() // Refresh the transactions list
    console.log("[Transactions] Refund successful, refreshing transaction list")
  }

  // Handler for cancelling the refund
  const handleRefundCancel = () => {
    console.log("[Transactions] RefundDeposit cancel clicked, closing modal")
    localStorage.removeItem("refund_transaction_data")
    setShowRefundPopup(false)
  }

  // Add effect to close menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      // Don't process if there's no selected transaction
      if (!selectedTransaction) return

      const target = event.target as Element

      // Only close if clicked outside both the dropdown and button
      // Make sure we're not clicking on any child of the dropdown
      const isClickInsideDropdown = !!target.closest(".email-action-dropdown")
      const isClickOnDropdownTrigger = !!target.closest(".dropdown-trigger")

      // If clicked anywhere else, close the dropdown
      if (!isClickInsideDropdown && !isClickOnDropdownTrigger) {
        setSelectedTransaction(null)
      }
    }

    // Add document level event listener, but only if dropdown is open
    if (selectedTransaction) {
      // Use 'click' instead of 'mousedown' for better behavior
      document.addEventListener("click", handleClickOutside)
    }

    return () => {
      document.removeEventListener("click", handleClickOutside)
    }
  }, [selectedTransaction])

  // Add effect to log modal state changes
  useEffect(() => {
    if (showRefundPopup) {
      const savedRefundData = localStorage.getItem("refund_transaction_data")
      console.log(
        "[Transactions] RefundDeposit modal opened, stored data exists:",
        !!savedRefundData,
      )

      // If modal is shown but no refund data exists, close the modal
      if (!savedRefundData) {
        console.log("[Transactions] Modal is open but no refund data exists, closing modal")
        setShowRefundPopup(false)
      }
    } else {
      console.log("[Transactions] RefundDeposit modal closed or not showing")
    }
  }, [showRefundPopup])

  return (
    <div className="p-6">
      <h1 className="text-2xl font-semibold text-gray-800 dark:text-gray-200 mb-6">Transactions</h1>
      <div className="w-full bg-white dark:bg-gray-900 rounded-lg p-4">
        <FilterToolbar
          mainFilter={mainFilter}
          subFilter={subFilter}
          statusFilter={statusFilter}
          setMainFilter={setMainFilter}
          setSubFilter={setSubFilter}
          setStatusFilter={setStatusFilter}
          currentPage={currentPage}
          totalPages={totalPages}
          goToNextPage={goToNextPage}
          goToPrevPage={goToPrevPage}
          refreshTransactions={loadTxs}
          transactionsLoading={transactionsLoading}
        />

        <TransactionList
          transactions={currentTransactions}
          currentPage={currentPage}
          setCurrentPage={setCurrentPage}
          totalPages={totalPages}
          transactionsLoading={transactionsLoading}
          selectedTransaction={selectedTransaction}
          setSelectedTransaction={setSelectedTransaction}
          handleRegeneratePaylinkClick={handleRegeneratePaylinkClick}
          handleRefundPaymentClick={handleRefundPaymentClick}
          handleCopyPaylink={handleCopyPaylink}
          canRegeneratePaylink={canRegeneratePaylink}
        />
      </div>

      {/* Regenerate Payment Link Modal */}
      {showPaylinkPopup && selectedTransaction && "emailPaymentAction" in selectedTransaction && (
        <RegeneratePaylink
          transaction={selectedTransaction as EmailPaymentTransaction}
          onClose={() => setShowPaylinkPopup(false)}
        />
      )}

      {/* Refund Payment Modal */}
      {showRefundPopup && (
        <div className="z-[9999]">
          {(() => {
            // Get saved refund transaction data
            const savedRefundData = localStorage.getItem("refund_transaction_data")
            if (!savedRefundData) {
              console.error("[Transactions] No refund transaction data found in localStorage")
              return null
            }

            try {
              const refundData = JSON.parse(savedRefundData)

              return (
                <RefundDeposit
                  emailHash={refundData.to || ""}
                  escrowSecret={refundData.escrowSecret}
                  obsidionAccountAddress={refundData.obsidionAccountAddress}
                  partialAddress={refundData.partialAddress}
                  tokenInfo={refundData.tokenInfo}
                  onSuccess={() => {
                    handleRefundSuccess()
                  }}
                  onCancel={() => {
                    handleRefundCancel()
                  }}
                />
              )
            } catch (error) {
              console.error("[Transactions] Error parsing refund data:", error)
              return null
            }
          })()}
        </div>
      )}

      {/* Toast notification for copy action */}
      <CopyNotification show={showCopyNotification} />
    </div>
  )
}
