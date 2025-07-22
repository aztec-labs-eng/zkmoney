import {
  Transaction,
  TokenTransaction,
  EmailPaymentTransaction,
  EmailRegistryTransaction,
  IdentityRegistryTransaction,
  FaucetTransaction,
  AccountCreationTransaction,
} from "src/types"

// Constants
export const ITEMS_PER_PAGE = 10

// Type guard functions
export function isTokenTransaction(tx: Transaction): tx is TokenTransaction {
  return (
    "action" in tx &&
    !("emailPaymentAction" in tx) &&
    !("emailRegistryAction" in tx) &&
    !("identityRegistryAction" in tx) &&
    tx.action !== "faucet" &&
    tx.action !== "create_account" &&
    tx.action !== "import_account"
  )
}

export function isFaucetTransaction(tx: Transaction): tx is FaucetTransaction {
  return "action" in tx && tx.action === "faucet"
}

export function isEmailPaymentTransaction(tx: Transaction): tx is EmailPaymentTransaction {
  return "emailPaymentAction" in tx
}

export function isEmailRegistryTransaction(tx: Transaction): tx is EmailRegistryTransaction {
  return "emailRegistryAction" in tx
}

export function isIdentityRegistryTransaction(tx: Transaction): tx is IdentityRegistryTransaction {
  return "identityRegistryAction" in tx
}

export function isAccountCreationTransaction(tx: Transaction): tx is AccountCreationTransaction {
  return "action" in tx && (tx.action === "create_account" || tx.action === "import_account")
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

export const formatTime = (ms: number) => {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = seconds % 60
  return `${minutes}:${remainingSeconds.toString().padStart(2, "0")}`
}

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export const actionAttribution = (action: string) => {
  const actions = {
    "mint": "Minted",
    "send": "Sent",
    "shield": "Shielded",
    "unshield": "Unshielded",
    "redeem": "Redeemed",
    "faucet": "Received from faucet",
    "Pay To Email": "Email Payment to",
    "Claim With Email": "Claimed Email Payment from",
    "Claim Back": "Reclaimed Email Payment from",
    "Refunded": "Refunded Email Payment to",
    "create_account": "Created Account",
    "import_account": "Imported Account",
  }
  return actions[action as keyof typeof actions] || ""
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
