import { Transaction } from "src/types"

// Constants
export const ITEMS_PER_PAGE = 10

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
  return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`
}

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export const actionAttribution = (action: string) => {
  const actions = {
    mint: "Minted",
    send: "Sent",
    shield: "Shielded",
    unshield: "Unshielded",
    redeem: "Redeemed",
    "Pay To Email": "Email Payment to",
    "Claim With Email": "Claimed Email Payment from",
    "Claim Back": "Reclaimed Email Payment from",
    "Refunded": "Refunded Email Payment to"
  }
  return actions[action as keyof typeof actions] || ""
}

// Filter transactions based on filter type
export const filterTransactions = (transactions: Transaction[], filter: string) => {
  return transactions.filter(tx => {
    // Basic filtering for valid transactions
    const isValidTx = tx.token !== null || tx.queueId || tx.emailRegistryAction || tx.emailPaymentAction || tx.identityRegistryAction
    
    // Apply type filter
    if (filter === "all") return isValidTx
    if (filter === "token") return tx.token !== null && !tx.emailPaymentAction && !tx.emailRegistryAction && !tx.identityRegistryAction
    if (filter === "email-payment") return tx.emailPaymentAction !== undefined
    if (filter === "email-registry") return tx.emailRegistryAction !== undefined
    if (filter === "zkid-registry") return tx.identityRegistryAction !== undefined
    if (filter === "contract") return isValidTx && !tx.token && !tx.emailPaymentAction && !tx.emailRegistryAction && !tx.identityRegistryAction
    
    return isValidTx
  })
}

// Check if a transaction is an email payment that can have a link regenerated
export const canRegeneratePaylink = (tx: Transaction): boolean => {
  return (
    tx.emailPaymentAction === "Pay To Email" && 
    tx.status === "success" &&
    !tx.isRefunded &&
    !tx.isClaimed &&
    !!tx.escrowSecret && 
    !!tx.kernelAccountAddress && 
    !!tx.partialAddress
  )
} 