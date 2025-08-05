import { CheckCircle, Clock, Loader2, XCircle } from "lucide-react"
import { EmailPaymentActionEnum, OtherActionEnum, TokenActionEnum } from "src/backend"
import { ACTION } from "src/backend/services/Transaction"
import {
  Transaction,
  TokenTransaction,
  EmailPaymentTransaction,
  EmailRegistryTransaction,
  IdentityRegistryTransaction,
  FaucetTransaction,
  AccountCreationTransaction,
  AccountActions,
} from "src/types"
import cn from "classnames"

// Constants
export const ITEMS_PER_PAGE = 10

// Type guard functions
//TODO:Make sure there are no duplicate type guards
export function isTokenTransaction(tx: Transaction): tx is TokenTransaction {
  return (
    ACTION.action in tx &&
    !(ACTION.emailPayment in tx) &&
    !(ACTION.email in tx) &&
    !(ACTION.identity in tx) &&
    tx.action !== OtherActionEnum.FAUCET &&
    tx.action !== AccountActions.CREATE_ACCOUNT &&
    tx.action !== AccountActions.IMPORT_ACCOUNT
  )
}

export function isFaucetTransaction(tx: Transaction): tx is FaucetTransaction {
  return ACTION.action in tx && tx.action === OtherActionEnum.FAUCET
}

export function isEmailPaymentTransaction(tx: Transaction): tx is EmailPaymentTransaction {
  return ACTION.emailPayment in tx
}

export function isEmailRegistryTransaction(tx: Transaction): tx is EmailRegistryTransaction {
  return ACTION.email in tx
}

export function isIdentityRegistryTransaction(tx: Transaction): tx is IdentityRegistryTransaction {
  return ACTION.identity in tx
}

export function isAccountCreationTransaction(tx: Transaction): tx is AccountCreationTransaction {
  return (
    ACTION.action in tx &&
    (tx.action === AccountActions.CREATE_ACCOUNT || tx.action === AccountActions.IMPORT_ACCOUNT)
  )
}

// Helper Functions
export const formatDate = (timestamp: number) => {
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

// Get the appropriate status text to display
export const getStatusText = (tx: Transaction): string => {
  // If it's a pending transaction with a detailed status, show the detailed status
  if (tx.status === "pending" && tx.detailedStatus) {
    return capitalize(tx.detailedStatus)
  }
  // Otherwise use the main status
  return capitalize(tx.status)
}

export const formatTime = (ms: number) => {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = seconds % 60
  return `${minutes}:${remainingSeconds.toString().padStart(2, "0")}`
}

export const capitalize = (s: string) => {
  if (!s) return ""
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export const actionAttribution = (action: string) => {
  const actions = {
    [TokenActionEnum.MINT]: "Minted",
    [TokenActionEnum.SEND]: "Sent",
    [TokenActionEnum.SHIELD]: "Shielded",
    [TokenActionEnum.UNSHIELD]: "Unshielded",
    [TokenActionEnum.REDEEM]: "Redeemed",
    [OtherActionEnum.FAUCET]: "Received from faucet",
    [EmailPaymentActionEnum.PAY]: "Email Payment to",
    [EmailPaymentActionEnum.CLAIM]: "Claimed Email Payment from",
    [EmailPaymentActionEnum.REFUNDED]: "Refunded Email Payment to",
    [EmailPaymentActionEnum.CLAIMED]: "Claimed Email Payment from",
    [AccountActions.CREATE_ACCOUNT]: "Created Account",
    [AccountActions.IMPORT_ACCOUNT]: "Imported Account",
  }
  return actions[action as keyof typeof actions] || ""
}

// Add function to get status icon for pending transactions
export const getStatusIcon = (tx: Transaction) => {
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
export const getStatusClassname = (tx: Transaction) => {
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
export const getTimeInfo = (tx: Transaction) => {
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

// Filter transactions based on filter type
export const filterTransactions = (transactions: Transaction[], filter: string) => {
  return transactions.filter((tx) => {
    // Basic filtering for valid transactions
    const isValidTx =
      isTokenTransaction(tx) ||
      isFaucetTransaction(tx) ||
      tx.queueId ||
      isEmailRegistryTransaction(tx) ||
      isEmailPaymentTransaction(tx) ||
      isIdentityRegistryTransaction(tx) ||
      isAccountCreationTransaction(tx)

    // Apply type filter
    if (filter === "all") return isValidTx

    // Handle combined filter values from the new two-filter system
    if (filter === "transactions-all") {
      return (
        isTokenTransaction(tx) ||
        isFaucetTransaction(tx) ||
        isEmailPaymentTransaction(tx) ||
        (isValidTx &&
          !isEmailRegistryTransaction(tx) &&
          !isIdentityRegistryTransaction(tx) &&
          !isAccountCreationTransaction(tx))
      )
    }
    if (filter === "actions-all") {
      return (
        isEmailRegistryTransaction(tx) ||
        isIdentityRegistryTransaction(tx) ||
        isAccountCreationTransaction(tx)
      )
    }

    // Individual filter types
    if (filter === "token") return isTokenTransaction(tx) || isFaucetTransaction(tx)
    if (filter === "email-payment") return isEmailPaymentTransaction(tx)
    if (filter === "email-registry") return isEmailRegistryTransaction(tx)
    if (filter === "zkid-registry") return isIdentityRegistryTransaction(tx)
    if (filter === "account") return isAccountCreationTransaction(tx)
    if (filter === "contract")
      return (
        isValidTx &&
        !isTokenTransaction(tx) &&
        !isFaucetTransaction(tx) &&
        !isEmailPaymentTransaction(tx) &&
        !isEmailRegistryTransaction(tx) &&
        !isIdentityRegistryTransaction(tx) &&
        !isAccountCreationTransaction(tx)
      )

    return isValidTx
  })
}

// Check if a transaction is an email payment that can have a link regenerated
export const canRegeneratePaylink = (tx: Transaction): boolean => {
  if (!isEmailPaymentTransaction(tx)) return false

  return (
    tx.emailPaymentAction === "Pay To Email" &&
    tx.status === "success" &&
    !tx.isRefunded &&
    !tx.isClaimed &&
    !!tx.escrowSecret &&
    !!tx.obsidionAccountAddress &&
    !!tx.partialAddress
  )
}
