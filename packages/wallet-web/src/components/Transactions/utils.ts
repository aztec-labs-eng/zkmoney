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

// Constants
export const ITEMS_PER_PAGE = 10

// Type guard functions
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
