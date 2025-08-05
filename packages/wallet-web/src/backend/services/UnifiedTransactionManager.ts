import { TransactionService } from "./TransactionService"
import { TransactionQueueService } from "./TransactionQueueService"
import { QueueStatus, TransactionProgress } from "@obsidion/sdk"
import type {
  TokenInTxService,
  TokenAction,
  Transaction,
  EmailRegistryAction,
  IdentityRegistryAction,
} from "../../types"
import { EmailAction } from "src/hooks/useEmail"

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
   * Add a token transaction with automatic queue management
   * Returns the queue ID for tracking
   */
  async addTokenTransaction(
    action: TokenAction,
    token: TokenInTxService,
    to?: string,
    description?: string,
    estimatedDuration: number = 30000,
  ): Promise<string> {
    // Add to queue
    const queueService = TransactionQueueService.getInstance()
    const queueDescription = description || `${action} ${token.symbol}`
    const queueId = queueService.addToQueue(queueDescription, estimatedDuration)

    // Add to transaction service
    TransactionService.addTokenTransaction(
      action,
      token,
      QueueStatus.PENDING,
      undefined, // txHash will be updated later
      to,
      queueId,
    )

    return queueId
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
   * Create an email registry transaction
   */
  createEmailRegistryTransaction(
    queueId: string,
    txHash: string,
    actionType: EmailRegistryAction,
    email: string,
  ): void {
    TransactionService.createEmailRegistryTransaction(queueId, txHash, actionType, email)
  }

  /**
   * Start an email registry operation (register, change, unregister, remove)
   * Returns the queue ID for tracking
   */
  startEmailOperation(
    operationType: EmailAction,
    email: string,
    estimatedDuration: number = 240000,
  ): string {
    const descriptions = {
      [EmailAction.Register]: "Register Email in Registry",
      [EmailAction.Change]: "Change Email in Registry",
      [EmailAction.Remove]: "Removing Email from Registry",
    }

    const description = descriptions[operationType] as EmailAction
    return this.createQueueEntry(description, estimatedDuration)
  }

  /**
   * Create an identity registry transaction
   */
  createIdentityRegistryTransaction(
    queueId: string,
    txHash: string,
    actionType: IdentityRegistryAction,
    zkId: string,
  ): void {
    TransactionService.createIdentityRegistryTransaction(queueId, txHash, actionType, zkId)
  }

  /**
   * Update both queue and transaction when a transaction hash becomes available
   */
  updateTransactionHash(queueId: string, txHash: string): void {
    const queueService = TransactionQueueService.getInstance()

    // Update queue with tx hash
    queueService.updateStatus(
      queueId,
      QueueStatus.MINING,
      TransactionProgress.MINING,
      undefined,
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
  completeTransaction(queueId: string, status: QueueStatus, error?: string, txHash?: string): void {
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
