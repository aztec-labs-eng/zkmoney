import { useState, useRef, useEffect } from "react"
import {
  Loader2,
  SquareArrowOutUpRight,
  Clock,
  CheckCircle,
  XCircle,
  Copy,
  ArrowDown,
} from "lucide-react"
import { EXPLORER_URL, shortenAddressSm, shortenTxHash } from "src/utils"
import cn from "classnames"
import {
  Transaction,
  EmailPaymentTransaction,
  EmailRegistryTransaction,
  IdentityRegistryTransaction,
  TokenTransaction,
  AccountCreationTransaction,
  ContractCallTransaction,
} from "src/types"
import { CopyIconButton } from "../CopyIconButton"
import { usePayToEmail } from "src/hooks"

// Helper functions for type checking
const isEmailPaymentTx = (tx: Transaction): tx is EmailPaymentTransaction =>
  "emailPaymentAction" in tx

const isEmailRegistryTx = (tx: Transaction): tx is EmailRegistryTransaction =>
  "emailRegistryAction" in tx

const isIdentityRegistryTx = (tx: Transaction): tx is IdentityRegistryTransaction =>
  "identityRegistryAction" in tx

const isAccountCreationTx = (tx: Transaction): tx is AccountCreationTransaction =>
  "action" in tx &&
  !("token" in tx) &&
  !("emailPaymentAction" in tx) &&
  (tx.action === "create_account" || tx.action === "import_account")

const isTokenTx = (tx: Transaction): tx is TokenTransaction =>
  "token" in tx && "action" in tx && !isEmailPaymentTx(tx)

const isContractCallTx = (tx: Transaction): tx is ContractCallTransaction =>
  "action" in tx && tx.action === "contract_call"

type TransactionItemProps = {
  tx: Transaction
  selectedTransaction: Transaction | null
  setSelectedTransaction: (tx: Transaction | null) => void
  handleRegeneratePaylinkClick: (tx: Transaction) => void
  handleRefundPaymentClick: (tx: Transaction) => void
  handleCopyPaylink: (link: string) => void
  canRegeneratePaylink: (tx: Transaction) => boolean
}

export function TransactionItem({
  tx,
  selectedTransaction,
  setSelectedTransaction,
  handleRegeneratePaylinkClick,
  handleRefundPaymentClick,
  handleCopyPaylink,
  canRegeneratePaylink,
}: TransactionItemProps) {
  // Get payToEmailService for generating links
  const { payToEmailService } = usePayToEmail()

  // Refs for dropdown menu and button
  const dropdownRef = useRef<HTMLDivElement>(null)
  const dropdownButtonRef = useRef<HTMLButtonElement>(null)
  const [isDropdownOpen, setIsDropdownOpen] = useState(false)

  // Helper functions
  const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

  const formatTime = (ms: number) => {
    const seconds = Math.floor(ms / 1000)
    if (seconds < 60) return `${seconds}s`
    const minutes = Math.floor(seconds / 60)
    const remainingSeconds = seconds % 60
    return `${minutes}:${remainingSeconds.toString().padStart(2, "0")}`
  }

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

  const actionAttribution = (action: string) => {
    const actions = {
      "mint": "Minted",
      "send": "Sent",
      "shield": "Shielded",
      "unshield": "Unshielded",
      "redeem": "Redeemed",
      "Pay To Email": "Email Payment to",
      "Claim With Email": "Claimed Email Payment from",
      "Claim Back": "Reclaimed Email Payment from",
      "create_account": "Create Account",
      "import_account": "Import Account",
    }
    return actions[action as keyof typeof actions] || ""
  }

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
        return (
          <Loader2 className="w-3.5 h-3.5 text-blue-500 dark:text-blue-400 animate-spin mr-1" />
        )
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
    if (tx.status === "pending" && tx.detailedStatus) {
      // Different colors for different stages
      const stageColors = {
        pending: "text-yellow-800 dark:text-yellow-200 bg-yellow-100 dark:bg-yellow-900/30",
        signing: "text-blue-800 dark:text-blue-200 bg-blue-100 dark:bg-blue-900/30",
        proving: "text-indigo-800 dark:text-indigo-200 bg-indigo-100 dark:bg-indigo-900/30",
        simulating: "text-purple-800 dark:text-purple-200 bg-purple-100 dark:bg-purple-900/30",
        sending: "text-cyan-800 dark:text-cyan-200 bg-cyan-100 dark:bg-cyan-900/30",
        mining: "text-blue-800 dark:text-blue-200 bg-blue-100 dark:bg-blue-900/30",
      }

      return cn(
        baseClass,
        stageColors[tx.detailedStatus as keyof typeof stageColors] ||
          "text-blue-800 dark:text-blue-200 bg-blue-100 dark:bg-blue-900/30",
        "px-2 py-0.5 rounded",
      )
    }

    // For completed transactions, use the original styling
    return cn(
      baseClass,
      {
        success: "text-green-600 dark:text-green-400",
        failed: "text-red-600 dark:text-red-400",
        pending: "text-cyan-800 dark:text-cyan-200 bg-cyan-100 dark:bg-cyan-900/30",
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
            {estimatedRemaining ? ` (~ ${formatTime(estimatedRemaining)} left)` : ""}
          </span>
        </div>
      )
    }

    // For completed transactions, show the date
    return formatDate(tx.timestamp)
  }

  // Effect to handle dropdown local state
  useEffect(() => {
    // Only sync from parent to local state when the dropdown is being opened
    // This prevents auto-closing when selectedTransaction changes elsewhere
    if (selectedTransaction === tx) {
      setIsDropdownOpen(true)
    }
  }, [selectedTransaction, tx])

  // Handle dropdown toggle with local state first
  const handleDropdownToggle = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()

    // Toggle local state for immediate UI feedback
    const newDropdownState = !isDropdownOpen
    setIsDropdownOpen(newDropdownState)

    // Update parent state based on the new dropdown state
    if (newDropdownState) {
      setSelectedTransaction(tx)
    } else {
      setSelectedTransaction(null)
    }
  }

  // Add a click event handler to the document to close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node) &&
        dropdownButtonRef.current &&
        !dropdownButtonRef.current.contains(event.target as Node)
      ) {
        // Only close if dropdown is open
        if (isDropdownOpen) {
          setIsDropdownOpen(false)
          setSelectedTransaction(null)
        }
      }
    }

    // Add event listener if dropdown is open
    if (isDropdownOpen) {
      document.addEventListener("mousedown", handleClickOutside)
    }

    // Clean up event listener
    return () => {
      document.removeEventListener("mousedown", handleClickOutside)
    }
  }, [isDropdownOpen, setSelectedTransaction])

  // Generate payment link using PayToEmailService
  const generatePaylink = (
    escrowSecret: string,
    kernelAccountAddress: string,
    partialAddress: string,
    tokenAddress: string,
  ): string | null => {
    if (!payToEmailService) {
      console.error("Cannot generate payment link: PayToEmailService not initialized")
      return null
    }

    try {
      return payToEmailService.generatePaymentLink(
        escrowSecret,
        kernelAccountAddress,
        partialAddress,
        tokenAddress,
      )
    } catch (error) {
      console.error("Failed to generate payment link:", error)
      return null
    }
  }

  const renderDropdownContent = (tx: Transaction) => {
    // Handle the dropdown content based on transaction type
    if (isEmailPaymentTx(tx)) {
      return (
        <>
          <button
            onClick={(e) => {
              e.stopPropagation()
              // Don't close the dropdown immediately

              // Generate and copy the payment link directly
              if (
                tx.escrowSecret &&
                tx.kernelAccountAddress &&
                tx.partialAddress &&
                tx.tokenAddress
              ) {
                // Generate the payment link using the service
                let paylink: string | null

                if (payToEmailService) {
                  paylink = generatePaylink(
                    tx.escrowSecret,
                    tx.kernelAccountAddress,
                    tx.partialAddress,
                    tx.tokenAddress,
                  )
                } else {
                  // Fallback to direct URL construction if service not available
                  const baseUrl = window.location.origin
                  const params = new URLSearchParams()
                  params.append("secret", tx.escrowSecret)
                  params.append("sender", tx.kernelAccountAddress)
                  params.append("partial", tx.partialAddress)
                  const queryString = params.toString()
                  paylink = `${baseUrl}/email_payments?${queryString}`
                }

                if (paylink) {
                  // Copy to clipboard
                  navigator.clipboard
                    .writeText(paylink)
                    .then(() => {
                      // Show feedback message without closing dropdown
                      handleCopyPaylink(paylink as string)

                      // Save the paylink to the transaction if it doesn't exist
                      if (!tx.paylink) {
                        handleRegeneratePaylinkClick(tx)
                      }

                      // Close the dropdown after successful copy
                      setIsDropdownOpen(false)
                      setSelectedTransaction(null)
                    })
                    .catch((err) => {
                      console.error("Failed to copy payment link:", err)
                      alert("Failed to copy payment link")
                    })
                } else {
                  alert("Failed to generate payment link")
                }
              } else {
                alert("Cannot generate payment link: missing required information")
              }
            }}
            className="flex items-center w-full px-4 py-2 text-sm text-left text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
          >
            <Copy className="mr-2 h-4 w-4 text-gray-600 dark:text-gray-400" />
            Copy Payment link
          </button>

          <button
            onClick={(e) => {
              e.stopPropagation()
              console.log("[Transactions] Refund payment button clicked in dropdown", {
                txHash: tx.txHash,
                hasEscrowSecret: !!tx.escrowSecret,
                hasPartialAddress: !!tx.partialAddress,
                hasKernelAccountAddress: !!tx.kernelAccountAddress,
              })
              handleRefundPaymentClick(tx)
            }}
            className="flex items-center w-full px-4 py-2 text-sm text-left text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
          >
            <ArrowDown className="mr-2 h-4 w-4 text-red-600 dark:text-red-400" />
            Refund payment
          </button>
        </>
      )
    }

    // Default empty dropdown for other transaction types
    return null
  }

  return (
    <div className="py-2 px-4 border-b border-gray-200 dark:border-gray-700 last:border-b-0">
      <div className="flex justify-between items-center">
        <div className="flex flex-col justify-between h-full space-y-2">
          <div className="flex items-center space-x-2">
            <span className="font-semibold text-gray-800 dark:text-gray-200">
              {isEmailPaymentTx(tx)
                ? tx.emailPaymentAction // Just display the action name directly
                : isEmailRegistryTx(tx)
                ? tx.emailRegistryAction // Display email registry action
                : isIdentityRegistryTx(tx)
                ? tx.identityRegistryAction // Display identity registry action
                : isContractCallTx(tx)
                ? "Contract Call"
                : isAccountCreationTx(tx)
                ? (tx as AccountCreationTransaction).action === "create_account"
                  ? "Create Account"
                  : "Import Account"
                : isTokenTx(tx)
                ? "Token"
                : "Contract Interaction"}
            </span>
            {/* Add badge for contract calls */}
            {isContractCallTx(tx) && (
              <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-orange-100 dark:bg-orange-900/30 text-orange-800 dark:text-orange-300">
                Contract Call
              </span>
            )}
            {/* Add badge for email payments */}
            {isEmailPaymentTx(tx) && (
              <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-purple-100 dark:bg-blue-900/30 text-purple-800 dark:text-blue-300">
                Email Payment
              </span>
            )}
            {/* Add refunded badge for refunded transactions */}
            {isEmailPaymentTx(tx) && tx.isRefunded && (
              <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-300">
                Refunded
              </span>
            )}
            {/* Add claimed badge for claimed transactions */}
            {isEmailPaymentTx(tx) && tx.isClaimed && (
              <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300">
                Claimed
              </span>
            )}
            {/* Add badge for email registry actions */}
            {isEmailRegistryTx(tx) && (
              <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-teal-100 dark:bg-teal-900/30 text-teal-800 dark:text-teal-300">
                Email Registry
              </span>
            )}
            {/* Add badge for identity registry actions */}
            {isIdentityRegistryTx(tx) && (
              <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-indigo-100 dark:bg-indigo-900/30 text-indigo-800 dark:text-indigo-300">
                ZKID Registry
              </span>
            )}
            {isAccountCreationTx(tx) && (
              <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300">
                {(tx as AccountCreationTransaction).action === "create_account"
                  ? "Create Account"
                  : "Import Account"}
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
          {isTokenTx(tx) ? (
            <>
              <div className="flex items-center gap-2">
                <img src={tx.token.logo} alt="logo" className="w-4 h-4" />
                <div className="text-md font-medium text-center text-gray-800 dark:text-gray-200">
                  {tx.token.hasUnknownAmount
                    ? "Transaction processed"
                    : `${tx.token.amount} ${tx.token.symbol}`}
                </div>
              </div>
              <div className="text-sm font-medium text-center text-gray-500 dark:text-gray-400">
                {"to" in tx
                  ? isEmailPaymentTx(tx)
                    ? `${
                        (tx as EmailPaymentTransaction).emailPaymentAction === "Pay To Email"
                          ? "Email Payment to"
                          : (tx as EmailPaymentTransaction).emailPaymentAction ===
                            "Claim With Email"
                          ? "Claimed Email Payment from"
                          : (tx as EmailPaymentTransaction).emailPaymentAction === "Claim Back"
                          ? "Reclaimed Payment from Email"
                          : "Reclaimed Email Payment from"
                      } ${shortenAddressSm((tx as EmailPaymentTransaction).to as string)}`
                    : isEmailRegistryTx(tx)
                    ? `${tx.emailRegistryAction} : ${tx.to}`
                    : isIdentityRegistryTx(tx)
                    ? `${tx.identityRegistryAction} with ID ${
                        tx.identityRegistryAction === "Remove ZKID" && tx.to === "0"
                          ? "removed by address"
                          : shortenAddressSm(tx.to as string)
                      }`
                    : isAccountCreationTx(tx)
                    ? (tx as AccountCreationTransaction).action === "create_account"
                      ? "Created Account"
                      : "Imported Account"
                    : isTokenTx(tx)
                    ? `${actionAttribution((tx as TokenTransaction).action)} to ${shortenAddressSm(
                        tx.to as string,
                      )}`
                    : null
                  : null}
              </div>
            </>
          ) : isEmailPaymentTx(tx) ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-sm font-medium text-center text-gray-500 dark:text-gray-400">
                {"to" in tx
                  ? `${
                      (tx as EmailPaymentTransaction).emailPaymentAction === "Pay To Email"
                        ? "Email Payment to"
                        : (tx as EmailPaymentTransaction).emailPaymentAction === "Claim With Email"
                        ? "Claimed Email Payment"
                        : (tx as EmailPaymentTransaction).emailPaymentAction === "Claim Back"
                        ? "Reclaimed Payment from Email"
                        : "Reclaimed Email Payment from"
                    } ${shortenAddressSm((tx as EmailPaymentTransaction).to!)}`
                  : `${(tx as EmailPaymentTransaction).emailPaymentAction}`}
              </div>
            </div>
          ) : isEmailRegistryTx(tx) ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-sm font-medium text-center text-gray-500 dark:text-gray-400">
                {"to" in tx
                  ? `${tx.emailRegistryAction} for ${tx.to}`
                  : `${tx.emailRegistryAction}`}
              </div>
            </div>
          ) : isIdentityRegistryTx(tx) ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-sm font-medium text-center text-gray-500 dark:text-gray-400">
                {"to" in tx
                  ? `${tx.identityRegistryAction} with ID ${
                      tx.identityRegistryAction === "Remove ZKID" && tx.to === "0"
                        ? "removed by address"
                        : shortenAddressSm(tx.to as string)
                    }`
                  : `${tx.identityRegistryAction}`}
              </div>
            </div>
          ) : isAccountCreationTx(tx) ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-sm font-medium text-center text-gray-500 dark:text-gray-400">
                {(tx as AccountCreationTransaction).action === "create_account"
                  ? "Create Account"
                  : "Import Account"}
                {tx.accountAddress && ` (${shortenAddressSm(tx.accountAddress)})`}
              </div>
            </div>
          ) : isContractCallTx(tx) ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-sm font-medium text-center text-gray-500 dark:text-gray-400">
                Call to {shortenAddressSm(tx.to)}
                {tx.functionName && (
                  <div className="text-xs text-gray-400 dark:text-gray-500 mt-1">
                    Method: {tx.functionName}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-center h-full">
              <div className="text-sm font-medium text-center text-gray-500 dark:text-gray-400">
                {tx.description
                  ? tx.description
                  : tx.queueId
                  ? "Transaction in progress"
                  : "No token data"}
              </div>
            </div>
          )}
        </div>
        <div className="flex flex-col justify-between items-end h-full space-y-2">
          <div className="flex items-center space-x-2">
            {/* Add actions dropdown for email payments */}
            {canRegeneratePaylink(tx) && (
              <div ref={dropdownRef} className="relative group email-action-dropdown">
                <button
                  ref={dropdownButtonRef}
                  onClick={handleDropdownToggle}
                  className="ml-2 p-1.5 text-white dark:text-white bg-purple-600 dark:bg-blue-800 hover:bg-purple-700 dark:hover:bg-blue-700 rounded flex items-center space-x-1 shadow-sm transition-colors dropdown-trigger"
                  title="Email payment options"
                >
                  <span className="text-xs font-medium">Manage Payment</span>
                </button>

                {isDropdownOpen && (
                  <div
                    className="absolute right-0 mt-1 w-56 bg-white dark:bg-gray-800 shadow-xl rounded-md py-1 z-[999] border border-gray-200 dark:border-gray-700 email-action-dropdown"
                    onClick={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                  >
                    {renderDropdownContent(tx)}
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
              {tx.detailedStatus === "initializing" && "Initializing transaction..."}
              {tx.detailedStatus === "signing" && "Signing transaction with your keys..."}
              {tx.detailedStatus === "proving" && "Generating zero-knowledge proof..."}
              {tx.detailedStatus === "proving and sending" &&
                "Generating proof and preparing to send..."}
              {tx.detailedStatus === "simulating" && "Simulating transaction execution..."}
              {tx.detailedStatus === "constructing" && "Constructing transaction..."}
              {tx.detailedStatus === "checking" && "Checking transaction requirements..."}
              {tx.detailedStatus === "mining" && "Transaction being processed by the network..."}
              {tx.detailedStatus === "sending" && "Sending transaction to the network..."}
              {(!tx.detailedStatus || tx.detailedStatus === "pending") &&
                "Preparing transaction..."}
            </div>
            <div className="text-xs text-right text-gray-600 dark:text-gray-400">
              {tx.progress}% complete
            </div>
          </div>
        </div>
      )}

      {/* Show error message if transaction failed */}
      {tx.error && (
        <div className="mt-1 text-xs text-red-600 dark:text-red-400">Error: {tx.error}</div>
      )}
    </div>
  )
}
