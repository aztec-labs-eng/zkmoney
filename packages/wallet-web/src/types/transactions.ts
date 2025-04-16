import { TokenAction, TokenInTxService, EmailPaymentAction, EmailRegistryAction, IdentityRegistryAction } from "./tokens"

export type TransactionStatus = "pending" | "success" | "failed"

// More detailed status that mirrors the queue status
export type DetailedTransactionStatus = 
  | "pending" 
  | "signing" 
  | "proving" 
  | "simulating" 
  | "sending" 
  | "success" 
  | "failed"

export type Transaction = {
  action: TokenAction | EmailPaymentAction
  token?: TokenInTxService | null
  from?: string
  to?: string
  timestamp: number
  status: TransactionStatus
  txHash: string
  // New fields for real-time tracking
  queueId?: string                      // ID from the transaction queue if still active
  detailedStatus?: DetailedTransactionStatus // More granular status from the queue
  progress?: number                     // Progress percentage (0-100)
  error?: string                        // Error message if failed
  startTime?: number                    // When the transaction started processing
  endTime?: number                      // When the transaction finished processing
  estimatedDuration?: number            // Estimated duration in milliseconds
  description?: string                  // Human-readable description of the transaction
  // Actions for internal Contracts
  emailPaymentAction?: EmailPaymentAction
  emailRegistryAction?: EmailRegistryAction
  identityRegistryAction?: IdentityRegistryAction
  // Email payment link details
  escrowSecret?: string                 // Secret used for the escrow contract
  kernelAccountAddress?: string         // Sender's kernel account address
  partialAddress?: string               // Partial address of the escrow contract
  paylink?: string                      // Generated payment link
  isRefunded?: boolean                  // Whether the email payment has been refunded
  isClaimed?: boolean                   // Whether the email payment has been claimed by the recipient
}