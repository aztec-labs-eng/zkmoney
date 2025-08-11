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
} from "../../../types"
import { TransactionStore, TransactionQueueManager } from "./index"
import { EmailAction, IDAction } from "src/hooks"
import { EventEmitter } from "eventemitter3"

/**
 * TransactionService - A facade that provides a single interface for managing transactions
 * It coordinates between TransactionStore and TransactionQueueManager, reducing code duplication
 *
 * This manager does NOT handle event subscriptions directly - that's handled by hooks like useServiceStatus
 */
export class TransactionService {
  private static instance: TransactionService | null = null
  private serviceSubscriptions = new Map<
    string,
    { service: EventEmitter; handler: (stage: string, progress: number, txHash?: string) => void }
  >()

  private constructor() {}

  static getInstance(): TransactionService {
    if (!TransactionService.instance) {
      TransactionService.instance = new TransactionService()
    }
    return TransactionService.instance
  }

  /**
   * Create a queue entry for any transaction type
   * Returns the queue ID
   */
  createQueueEntry(description: string, estimatedDuration: number = 120000): string {
    const queueService = TransactionQueueManager.getInstance()
    return queueService.addToQueue(description, estimatedDuration)
  }

  /**
   * Start tracking a transaction operation with optional service event subscription
   * Returns the queue ID for tracking
   */
  startTrackingTx(
    operationType: Action,
    estimatedDuration: number = 240000,
    service: EventEmitter,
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
    const queueId = this.createQueueEntry(description, estimatedDuration)

    // Auto-subscribe if service provided
    if (service) {
      this.autoSubscribeToService(service, queueId)
    }

    return queueId
  }

  /**
   * Auto-subscribe to service events for a specific queue item
   */
  private autoSubscribeToService(service: EventEmitter, queueId: string) {
    const queueService = TransactionQueueManager.getInstance()

    const statusHandler = (stage: string, progress: number, txHash?: string) => {
      queueService.updateStatus(queueId, stage as any, progress, undefined, txHash)
    }

    service.on("status", statusHandler)

    // Store the subscription for cleanup
    this.serviceSubscriptions.set(queueId, { service, handler: statusHandler })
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
        TransactionStore.addTokenTransaction(
          actionType as TokenActionEnum,
          token,
          status as TransactionStatus,
          txHash,
          recipient,
          queueId,
          hasUnknownAmount,
        )
        this.updateTransactionHash(queueId, txHash)
        return
      }

      // Faucet transaction
      if (this.isFaucetAction(actionType)) {
        if (!token) {
          throw new Error("Token is required for faucet transactions")
        }
        TransactionStore.addFaucetTransaction(
          token,
          status as TransactionStatus,
          txHash as string,
          queueId,
        )
        this.updateTransactionHash(queueId, txHash)
        return
      }

      // Email registry transactions
      if (this.isEmailRegistryAction(actionType)) {
        if (!email || !txHash) {
          throw new Error("Email and txHash are required for email registry transactions")
        }
        TransactionStore.createEmailRegistryTransaction(
          queueId,
          txHash,
          actionType as EmailRegistryAction,
          email,
        )
        this.updateTransactionHash(queueId, txHash)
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

        TransactionStore.createIdentityRegistryTransaction(
          queueId,
          txHash,
          actionType as IdentityRegistryAction,
          zkIdToUse,
        )
        this.updateTransactionHash(queueId, txHash)
        return
      }

      // Email payment transactions
      if (this.isEmailPaymentAction(actionType)) {
        if (!txHash) {
          throw new Error("txHash is required for email payment transactions")
        }
        TransactionStore.createEmailPaymentTransaction(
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
        this.updateTransactionHash(queueId, txHash)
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
    const queueService = TransactionQueueManager.getInstance()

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
      TransactionStore.updateActiveTransactionsFromQueue([queueItem])
    }
  }

  /**
   * Complete a transaction (success or failure) with auto-cleanup of service subscriptions
   */
  completeTransaction(queueId: string, status: QueueStatus, txHash?: string, error?: string): void {
    const queueService = TransactionQueueManager.getInstance()
    const queueStatus = status === QueueStatus.SUCCESS ? QueueStatus.SUCCESS : QueueStatus.FAILED
    const progress =
      status === QueueStatus.SUCCESS ? TransactionProgress.SUCCESS : TransactionProgress.FAILED

    // Update queue
    queueService.updateStatus(queueId, queueStatus, progress, error, txHash)

    // Update transaction
    const completionTime = Date.now()
    TransactionStore.updateTransactionCompletion(queueId, queueStatus, completionTime)

    // Auto-cleanup service subscription
    const subscription = this.serviceSubscriptions.get(queueId)
    if (subscription) {
      subscription.service.off("status", subscription.handler)
      this.serviceSubscriptions.delete(queueId)
    }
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
    const queueService = TransactionQueueManager.getInstance()

    // Update queue
    queueService.updateStatus(queueId, status, progress, undefined, txHash)

    // Update transaction via queue sync
    const queueItem = queueService.getQueue().find((item) => item.id === queueId)
    if (queueItem) {
      TransactionStore.updateActiveTransactionsFromQueue([queueItem])
    }
  }

  /**
   * Get all transactions
   */
  async getTransactions(): Promise<Transaction[]> {
    return TransactionStore.getTransactions()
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
    await TransactionStore.checkTransactionStatuses()
  }

  /**
   * Clear all transactions
   */
  clearTransactions(): void {
    TransactionStore.clearTransactions()
  }

  /**
   * Disable transaction monitoring
   */
  disableMonitoring(): void {
    TransactionStore.disableMonitoring()
  }

  /**
   * Check if monitoring is active
   */
  isMonitoring(): boolean {
    return TransactionStore.isMonitoring()
  }
}
