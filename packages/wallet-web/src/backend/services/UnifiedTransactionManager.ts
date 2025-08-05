import { TransactionService } from "./TransactionService"
import { TransactionQueueService } from "./TransactionQueueService"
import {
  EmailPaymentActionEnum,
  QueueStatus,
  TokenActionEnum,
  TransactionProgress,
} from "@obsidion/sdk"
import {
  type TokenInTxService,
  type Transaction,
  type EmailRegistryAction,
  type IdentityRegistryAction,
  type EmailPaymentAction,
  type Action,
  type TransactionStatus,
  FaucetActionEnum,
} from "../../types"
import { EmailAction } from "src/hooks/useEmail"
import { IDAction } from "src/hooks/useIdentityRegistry"

/**
 * UnifiedTransactionManager - A facade that provides a single interface for managing transactions
 * It coordinates between TransactionService and TransactionQueueService, reducing code duplication
 *
 * This manager does NOT handle event subscriptions directly - that's handled by hooks like useServiceStatus
 */
export class UnifiedTransactionManager {
  private static instance: UnifiedTransactionManager | null = null

  private constructor() {}

  static getInstance(): UnifiedTransactionManager {
    if (!UnifiedTransactionManager.instance) {
      UnifiedTransactionManager.instance = new UnifiedTransactionManager()
    }
    return UnifiedTransactionManager.instance
  }

  /**
   * Create a queue entry for any transaction type
   * Returns the queue ID
   */
  createQueueEntry(description: string, estimatedDuration: number = 120000): string {
    const queueService = TransactionQueueService.getInstance()
    return queueService.addToQueue(description, estimatedDuration)
  }

  /**
   * Start an email registry operation (register, change, unregister, remove)
   * Returns the queue ID for tracking
   */
  startTrackingTx(
    operationType: Action,
    estimatedDuration: number = 240000,
    params: {
      //might not need these params
      email?: string
      zkId?: string
      token?: TokenInTxService
      tokenAddress?: string
    } = {},
  ): string {
    const descriptions = {
      [EmailAction.Register]: "Register Email in Registry",
      [EmailAction.Change]: "Change Email in Registry",
      [EmailAction.Remove]: "Removing Email from Registry",
      [IDAction.ADD]: "Adding ZKID to Registry",
      [IDAction.REMOVE]: "Removing ZKID from Registry",
      [IDAction.REMOVE_ADDRESS]: "Removing ZKID with Address",
      [IDAction.REMOVE_PROOF]: "Removing ZKID with Proof",
      [TokenActionEnum.SEND]: "Sending Token",
      [TokenActionEnum.SHIELD]: "Shielding Token",
      [TokenActionEnum.UNSHIELD]: "Unshielding Token",
      [TokenActionEnum.REDEEM]: "Redeeming Token",
      [TokenActionEnum.MINT]: "Minting Token",
      [TokenActionEnum.BURN]: "Burning Token",
      [FaucetActionEnum.FAUCET]: "Receiving from Faucet",
      [EmailPaymentActionEnum.PAY]: "Paying to Email",
      [EmailPaymentActionEnum.CLAIM]: "Claiming from Email",
      [EmailPaymentActionEnum.CLAIM_BACK]: "Claiming back from Email",
      [EmailPaymentActionEnum.REFUNDED]: "Refunded Payment",
      [EmailPaymentActionEnum.CLAIMED]: "Claimed Payment",
    }

    const description = descriptions[operationType as keyof typeof descriptions] as string
    return this.createQueueEntry(description, estimatedDuration)
  }

  /**
   * Create a transaction of any type based on the action
   */
  recordTransaction(
    queueId: string,
    txHash: string,
    actionType: Action,
    params: {
      email?: string
      zkId?: string
      token?: TokenInTxService
      recipient?: string
      escrowSecret?: string
      obsidionAccountAddress?: string
      partialAddress?: string
      tokenAddress?: string
      paylink?: string
      status?: QueueStatus
      hasUnknownAmount?: boolean
    } = {},
  ): void {
    const {
      email,
      zkId,
      token,
      recipient,
      escrowSecret,
      obsidionAccountAddress,
      partialAddress,
      tokenAddress,
      paylink,
      status,
      hasUnknownAmount,
    } = params

    try {
      // Token transactions (from TOKEN_ACTIONS)
      if (this.isTokenAction(actionType)) {
        if (!token) {
          throw new Error("Token is required for token transactions")
        }
        TransactionService.addTokenTransaction(
          actionType as TokenActionEnum,
          token,
          status as TransactionStatus,
          txHash,
          recipient,
          queueId,
          hasUnknownAmount,
        )
        return
      }

      // Faucet transaction
      if (this.isFaucetAction(actionType)) {
        if (!token) {
          throw new Error("Token is required for faucet transactions")
        }
        TransactionService.addFaucetTransaction(
          token,
          status as TransactionStatus,
          txHash as string,
          queueId,
        )
        return
      }

      // Email registry transactions
      if (this.isEmailRegistryAction(actionType)) {
        if (!email || !txHash) {
          throw new Error("Email and txHash are required for email registry transactions")
        }
        TransactionService.createEmailRegistryTransaction(
          queueId,
          txHash,
          actionType as EmailRegistryAction,
          email,
        )
        return
      }

      // Identity registry transactions
      if (this.isIdentityRegistryAction(actionType)) {
        if (!txHash) {
          throw new Error("txHash is required for identity registry transactions")
        }

        // For remove operations, we might not have zkId, so use a placeholder
        const zkIdToUse = zkId || (actionType === IDAction.REMOVE_ADDRESS ? "REMOVED" : undefined)

        if (zkIdToUse === undefined) {
          throw new Error("zkId is required for identity registry transactions")
        }

        TransactionService.createIdentityRegistryTransaction(
          queueId,
          txHash,
          actionType as IdentityRegistryAction,
          zkIdToUse,
        )
        return
      }

      // Email payment transactions
      if (this.isEmailPaymentAction(actionType)) {
        if (!txHash) {
          throw new Error("txHash is required for email payment transactions")
        }
        TransactionService.createEmailPaymentTransaction(
          queueId,
          txHash,
          actionType as EmailPaymentAction,
          token,
          recipient,
          escrowSecret,
          obsidionAccountAddress,
          partialAddress,
          tokenAddress,
          paylink,
        )
        return
      }
    } catch (error) {
      console.error(`Error recording transaction: ${error}`)
    }

    this.updateTransactionHash(queueId, txHash, "Unknown action type")
  }

  /**
   * Helper function to check if an action is a token action
   */
  private isTokenAction(action: Action): boolean {
    return (
      action === TokenActionEnum.SEND ||
      action === TokenActionEnum.SHIELD ||
      action === TokenActionEnum.UNSHIELD ||
      action === TokenActionEnum.REDEEM ||
      action === TokenActionEnum.MINT ||
      action === TokenActionEnum.BURN
    )
  }

  private isFaucetAction(action: Action): boolean {
    return action === FaucetActionEnum.FAUCET
  }

  private isEmailRegistryAction(action: Action): boolean {
    return (
      action === EmailAction.Register ||
      action === EmailAction.Change ||
      action === EmailAction.Remove
    )
  }

  private isIdentityRegistryAction(action: Action): boolean {
    return (
      action === IDAction.ADD ||
      action === IDAction.REMOVE ||
      action === IDAction.REMOVE_ADDRESS ||
      action === IDAction.REMOVE_PROOF
    )
  }

  private isEmailPaymentAction(action: Action): boolean {
    return (
      action === EmailPaymentActionEnum.PAY ||
      action === EmailPaymentActionEnum.CLAIM ||
      action === EmailPaymentActionEnum.CLAIM_BACK ||
      action === EmailPaymentActionEnum.REFUNDED ||
      action === EmailPaymentActionEnum.CLAIMED
    )
  }

  /**
   * Update both queue and transaction when a transaction hash becomes available
   */
  updateTransactionHash(queueId: string, txHash: string, error?: string): void {
    const queueService = TransactionQueueService.getInstance()

    // Update queue with tx hash
    queueService.updateStatus(
      queueId,
      QueueStatus.MINING,
      TransactionProgress.MINING,
      error,
      txHash,
    )

    // The transaction will be updated automatically via updateActiveTransactionsFromQueue
    const queueItem = queueService.getQueue().find((item) => item.id === queueId)
    if (queueItem) {
      TransactionService.updateActiveTransactionsFromQueue([queueItem])
    }
  }

  /**
   * Complete a transaction (success or failure)
   */
  completeTransaction(queueId: string, status: QueueStatus, txHash?: string, error?: string): void {
    const queueService = TransactionQueueService.getInstance()
    const queueStatus = status === QueueStatus.SUCCESS ? QueueStatus.SUCCESS : QueueStatus.FAILED
    const progress =
      status === QueueStatus.SUCCESS ? TransactionProgress.SUCCESS : TransactionProgress.FAILED

    // Update queue
    queueService.updateStatus(queueId, queueStatus, progress, error, txHash)

    // Update transaction
    const completionTime = Date.now()
    TransactionService.updateTransactionCompletion(queueId, queueStatus, completionTime)
  }

  /**
   * Update transaction progress from service events
   * This is typically called from hooks that listen to service events
   */
  updateTransactionProgress(
    queueId: string,
    status: QueueStatus,
    progress: number,
    txHash?: string,
  ): void {
    const queueService = TransactionQueueService.getInstance()

    // Update queue
    queueService.updateStatus(queueId, status, progress, undefined, txHash)

    // Update transaction via queue sync
    const queueItem = queueService.getQueue().find((item) => item.id === queueId)
    if (queueItem) {
      TransactionService.updateActiveTransactionsFromQueue([queueItem])
    }
  }

  /**
   * Get all transactions
   */
  async getTransactions(): Promise<Transaction[]> {
    return TransactionService.getTransactions()
  }

  /**
   * Get active (pending) transactions
   */
  async getActiveTransactions(): Promise<Transaction[]> {
    const transactions = await this.getTransactions()
    return transactions.filter((tx) => tx.status === QueueStatus.PENDING)
  }

  /**
   * Check transaction statuses (for contract calls)
   */
  async checkTransactionStatuses(): Promise<void> {
    await TransactionService.checkTransactionStatuses()
  }

  /**
   * Clear all transactions
   */
  clearTransactions(): void {
    TransactionService.clearTransactions()
  }

  /**
   * Disable transaction monitoring
   */
  disableMonitoring(): void {
    TransactionService.disableMonitoring()
  }

  /**
   * Check if monitoring is active
   */
  isMonitoring(): boolean {
    return TransactionService.isMonitoring()
  }
}

// Export a convenient function to get the instance
export function getUnifiedTransactionManager(): UnifiedTransactionManager {
  return UnifiedTransactionManager.getInstance()
}
