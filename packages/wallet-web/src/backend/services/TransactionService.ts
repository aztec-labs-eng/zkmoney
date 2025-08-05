import {
  Transaction,
  TokenInTxService,
  TransactionStatus,
  TokenAction,
  EmailPaymentAction,
  EmailRegistryAction,
  IdentityRegistryAction,
  TokenTransaction,
  FaucetTransaction,
  EmailPaymentTransaction,
  EmailRegistryTransaction,
  IdentityRegistryTransaction,
  AccountCreationTransaction,
  AccountCreationAction,
  ContractCallTransaction,
} from "src/types"
import { AccountStorage, NetworkStorage } from "../storages"
import { assert } from "ts-essentials"
import { TransactionQueueService, TransactionQueueItem } from "./TransactionQueueService"
import { FaucetAction } from "src/types"
import { createAztecNodeClient, TxHash, TxStatus } from "@aztec/aztec.js"
import {
  TRANSACTION_PROGRESS,
  TRANSACTION_STATUS,
  QUEUE_STATUS,
  LOG_PREFIX,
  TRANSACTION_ACTIONS,
} from "./constants"
import { createTransactionObject, ACTION } from "./Transaction"
import { AccountActions } from "src/types/account"
import { QueueStatus } from "@obsidion/sdk"

export class TransactionService {
  private static isActivelyMonitoring = false
  private static _refreshInterval: ReturnType<typeof setInterval> | null = null

  public static async getTransactions() {
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    return currentAccount.transactions
  }

  // Delegate to the factory pattern for cleaner code
  private static _createTransactionObject(
    params: Partial<
      | TokenTransaction
      | FaucetTransaction
      | EmailPaymentTransaction
      | EmailRegistryTransaction
      | IdentityRegistryTransaction
      | AccountCreationTransaction
    >,
  ): Transaction | undefined {
    //moved the logic to the factory pattern
    return createTransactionObject(params)
  }

  // Then update _addTransaction to use this helper
  private static _addTransaction(
    params: Partial<
      | TokenTransaction
      | FaucetTransaction
      | EmailPaymentTransaction
      | EmailRegistryTransaction
      | IdentityRegistryTransaction
      | AccountCreationTransaction
    >,
  ) {
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")

    try {
      const transaction = this._createTransactionObject(params)
      if (transaction) {
        currentAccount.transactions.push(transaction)
        AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
      }
    } catch (error) {
      console.error(`${LOG_PREFIX} Failed to create transaction:`, error)
      // Re-throw to allow caller to handle the error
      throw error
    }
  }

  //UNUSED
  // Update all active transactions based on the current queue state
  public static updateActiveTransactionsFromQueue(queue: TransactionQueueItem[]) {
    // Exit early if there are no queue items to process
    if (queue.length === 0) {
      return
    }

    const currentAccount = AccountStorage.getCurrentAccount()
    if (!currentAccount) {
      console.log(`${LOG_PREFIX} No current account, skipping update`)
      return
    }

    // Check if there are any active transactions before proceeding
    const activeTxIds = currentAccount.transactions
      .filter((tx) => tx.queueId)
      .map((tx) => tx.queueId as string)

    if (activeTxIds.length === 0) {
      return // No active transactions to update
    }

    let hasUpdates = false
    let activeTransactions = 0

    // Update all transactions that have an active queueId
    currentAccount.transactions.forEach((tx, index) => {
      if (tx.queueId) {
        activeTransactions++
        const queueItem = queue.find((item) => item.id === tx.queueId)

        if (queueItem) {
          // Only update if something has actually changed
          const needsUpdate =
            tx.status !==
              (queueItem.status === QUEUE_STATUS.SUCCESS
                ? TRANSACTION_STATUS.SUCCESS
                : queueItem.status === QUEUE_STATUS.FAILED
                ? TRANSACTION_STATUS.FAILED
                : TRANSACTION_STATUS.PENDING) ||
            tx.detailedStatus !== queueItem.status ||
            tx.progress !== queueItem.progress ||
            (tx.error !== queueItem.error &&
              !(tx.error === null && queueItem.error === undefined) &&
              !(tx.error === undefined && queueItem.error === null)) ||
            (queueItem.txHash && tx.txHash !== queueItem.txHash)

          if (needsUpdate) {
            console.log(
              `${LOG_PREFIX} Updating active transaction:`,
              tx.queueId,
              "status:",
              queueItem.status,
            )

            // Map queue status to transaction status
            const status: TransactionStatus =
              queueItem.status === QUEUE_STATUS.SUCCESS
                ? TRANSACTION_STATUS.SUCCESS
                : queueItem.status === QUEUE_STATUS.FAILED
                ? TRANSACTION_STATUS.FAILED
                : TRANSACTION_STATUS.PENDING

            // Update transaction with the latest queue information
            currentAccount.transactions[index] = {
              ...tx,
              status,
              detailedStatus: queueItem.status as QueueStatus,
              progress: queueItem.progress,
              error: queueItem.error,
              txHash: queueItem.txHash || tx.txHash,
              endTime: queueItem.endTime,
            }

            hasUpdates = true
          }
        }
      }
    })

    if (hasUpdates) {
      console.log(`${LOG_PREFIX} Active transactions updated:`, activeTransactions)
      AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
    }
  }

  public static addTokenTransaction(
    action: TokenAction,
    token: TokenInTxService | null,
    status: TransactionStatus,
    txHash?: string,
    recipient?: string,
    queueId?: string,
    hasUnknownAmount?: boolean,
  ) {
    assert(token, "Token must be provided")
    assert(action !== "", "Action must be token related")

    console.log(`${LOG_PREFIX} Adding token transaction:`, {
      action,
      tokenSymbol: token.symbol,
      tokenAddress: token.address,
      amount: token.amount,
      hasUnknownAmount,
      txHash,
    })

    // If a queueId is provided, get the queue item to include its detailed information
    let queueItem: TransactionQueueItem | undefined
    if (queueId) {
      queueItem = TransactionQueueService.getInstance()
        .getQueue()
        .find((item) => item.id === queueId)
    }

    // Set unknown amount flag if specified
    if (hasUnknownAmount) {
      console.log(`${LOG_PREFIX} Setting hasUnknownAmount flag to true for`, token.symbol)
      token.hasUnknownAmount = true
    }

    console.log(`${LOG_PREFIX} Final token data:`, {
      symbol: token.symbol,
      amount: token.amount,
      hasUnknownAmount: token.hasUnknownAmount,
    })

    this._addTransaction({
      action,
      token,
      timestamp: Date.now(),
      status,
      txHash: txHash,
      to: recipient,
      queueId,
      detailedStatus: queueItem?.status as QueueStatus | undefined,
      progress: queueItem?.progress,
      error: queueItem?.error,
      startTime: queueItem?.startTime,
      endTime: queueItem?.endTime,
      estimatedDuration: queueItem?.estimatedDuration,
    })
  }

  public static addFaucetTransaction(
    token: TokenInTxService | null,
    status: TransactionStatus,
    txHash: string,
    queueId?: string,
  ) {
    assert(token, "Token must be provided")

    console.log(`${LOG_PREFIX} Adding faucet transaction:`, {
      tokenSymbol: token.symbol,
      tokenAddress: token.address,
      amount: token.amount,
      txHash,
    })

    // If a queueId is provided, get the queue item to include its detailed information
    let queueItem: TransactionQueueItem | undefined
    if (queueId) {
      queueItem = TransactionQueueService.getInstance()
        .getQueue()
        .find((item) => item.id === queueId)
    }

    this._addTransaction({
      action: TRANSACTION_ACTIONS.FAUCET as FaucetAction,
      token,
      timestamp: Date.now(),
      status,
      txHash: txHash,
      queueId,
      detailedStatus: queueItem?.status as QueueStatus | undefined,
      progress: queueItem?.progress,
      error: queueItem?.error,
      startTime: queueItem?.startTime,
      endTime: queueItem?.endTime,
      estimatedDuration: queueItem?.estimatedDuration,
      description: "Received tokens from faucet", // Clear description
    })
  }

  public static clearTransactions() {
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    currentAccount.transactions = []
    AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
  }

  public static createEmailPaymentTransaction(
    queueId: string,
    txHash: string,
    emailAction: EmailPaymentAction,
    token?: TokenInTxService | null,
    recipient?: string,
    escrowSecret?: string,
    obsidionAccountAddress?: string,
    partialAddress?: string,
    tokenAddress?: string,
    paylink?: string,
  ) {
    console.log(`${LOG_PREFIX} Creating email payment transaction:`, queueId)
    const queueItem = TransactionQueueService.getInstance()
      .getQueue()
      .find((item) => item.id === queueId)
    if (!queueItem) {
      console.log(`${LOG_PREFIX} Queue item not found:`, queueId)
      return
    }

    // Create email payment transaction object
    this._addTransaction({
      emailPaymentAction: emailAction, // Set the email-specific action
      token: token || undefined, // Use undefined instead of null
      timestamp: queueItem.startTime,
      status: TRANSACTION_STATUS.PENDING as TransactionStatus,
      txHash: txHash || "",
      to: recipient,
      queueId: queueId,
      detailedStatus: queueItem.status as QueueStatus,
      progress: queueItem.progress,
      startTime: queueItem.startTime,
      estimatedDuration: queueItem.estimatedDuration,
      description: queueItem.description,
      escrowSecret,
      obsidionAccountAddress,
      partialAddress,
      tokenAddress,
      paylink,
    })
  }

  // Check and refresh transaction status for transactions that should be completed
  public static async checkTransactionStatuses() {
    const currentAccount = AccountStorage.getCurrentAccount()
    if (!currentAccount) return

    // Get the transaction queue service
    const txQueueService = TransactionQueueService.getInstance()
    const queueItems = txQueueService.getQueue()

    // Find pending transactions with a queueId
    const pendingTransactions = currentAccount.transactions.filter(
      (tx) => tx.status === TRANSACTION_STATUS.PENDING && tx.queueId,
    )

    // Check if any completed transactions weren't updated
    pendingTransactions.forEach((tx) => {
      if (tx.txHash && tx.queueId) {
        const queueItem = queueItems.find((item) => item.id === tx.queueId)

        // If we have a txHash but queue is pending/missing, update to success
        if (!queueItem || queueItem.status === QUEUE_STATUS.PENDING) {
          console.log(`${LOG_PREFIX} Transaction ${tx.txHash} has hash but queue status is pending`)
          txQueueService.updateStatus(
            tx.queueId,
            QUEUE_STATUS.SUCCESS,
            TRANSACTION_PROGRESS.COMPLETE,
            undefined,
            tx.txHash,
          )
        }
      }
    })

    // Check contract call transactions
    await this.checkContractCallStatuses()
  }

  // Check status of pending contract call transactions using node.getTxReceipt
  private static async checkContractCallStatuses() {
    const currentAccount = AccountStorage.getCurrentAccount()
    if (!currentAccount) return

    // Find pending ContractCall transactions without queueId
    const pendingContractCalls = currentAccount.transactions.filter(
      (tx) =>
        tx.status === TRANSACTION_STATUS.PENDING &&
        !tx.queueId &&
        ACTION.action in tx &&
        tx.action === TRANSACTION_ACTIONS.CONTRACT_CALL,
    ) as ContractCallTransaction[]

    if (pendingContractCalls.length === 0) return

    console.log(
      `${LOG_PREFIX} Checking status of ${pendingContractCalls.length} pending contract call transactions`,
    )

    try {
      // Get node instance to query transaction receipts
      const network = NetworkStorage.getNetworkSync()
      const node = createAztecNodeClient(network.nodeUrl)

      for (const tx of pendingContractCalls) {
        if (tx.txHash) {
          try {
            const txHash = TxHash.fromString(tx.txHash)
            const receipt = await node.getTxReceipt(txHash)

            console.log(`${LOG_PREFIX} Transaction ${tx.txHash} status: ${receipt.status}`)

            // Update status based on receipt
            if (receipt.status === TxStatus.SUCCESS) {
              this.updateContractCallTransaction(tx.txHash, TRANSACTION_STATUS.SUCCESS as "success")
            } else if (
              receipt.status === TxStatus.APP_LOGIC_REVERTED ||
              receipt.status === TxStatus.TEARDOWN_REVERTED ||
              receipt.status === TxStatus.BOTH_REVERTED ||
              receipt.status === TxStatus.DROPPED
            ) {
              this.updateContractCallTransaction(tx.txHash, TRANSACTION_STATUS.FAILED as "failed")
            }
            // If still PENDING, leave it as is
          } catch (error) {
            // Transaction might not be found yet, which is normal for very recent transactions
            console.log(
              `${LOG_PREFIX} Could not get receipt for ${tx.txHash}:`,
              error instanceof Error ? error.message : error,
            )
          }
        }
      }
    } catch (error) {
      console.error(`${LOG_PREFIX} Error checking contract call statuses:`, error)
    }
  }

  // Update a specific contract call transaction status
  private static updateContractCallTransaction(txHash: string, status: "success" | "failed") {
    const currentAccount = AccountStorage.getCurrentAccount()
    if (!currentAccount) return

    const txIndex = currentAccount.transactions.findIndex((tx) => tx.txHash === txHash)
    if (txIndex >= 0) {
      const tx = currentAccount.transactions[txIndex]

      // Update transaction status and completion time
      currentAccount.transactions[txIndex] = {
        ...tx,
        status,
        detailedStatus: status === "success" ? QUEUE_STATUS.SUCCESS : QUEUE_STATUS.FAILED,
        endTime: Date.now(),
        progress: TRANSACTION_PROGRESS.COMPLETE,
      }

      AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
      console.log(`${LOG_PREFIX} ContractCall transaction ${txHash} updated to ${status}`)

      // Dispatch account update event to trigger UI refresh
      window.dispatchEvent(new Event("accountUpdated"))
    }
  }

  public static createEmailRegistryTransaction(
    queueId: string,
    txHash: string,
    emailAction: EmailRegistryAction,
    email: string,
  ) {
    console.log(`${LOG_PREFIX} Creating email registry transaction:`, queueId)
    const queueItem = TransactionQueueService.getInstance()
      .getQueue()
      .find((item) => item.id === queueId)
    if (!queueItem) {
      console.log(`${LOG_PREFIX} Queue item not found:`, queueId)
      return
    }

    // Create email registry transaction object
    this._addTransaction({
      emailRegistryAction: emailAction, // Only include this field
      timestamp: queueItem.startTime,
      status: TRANSACTION_STATUS.PENDING as TransactionStatus,
      txHash: txHash || "",
      to: email, // Store the email address as recipient
      queueId: queueId,
      detailedStatus: queueItem.status as QueueStatus,
      progress: queueItem.progress,
      startTime: queueItem.startTime,
      estimatedDuration: queueItem.estimatedDuration,
      description: queueItem.description,
    })
  }

  public static createIdentityRegistryTransaction(
    queueId: string,
    txHash: string,
    identityRegistryAction: IdentityRegistryAction,
    zkID: string,
  ) {
    console.log(`${LOG_PREFIX} Creating identity registry transaction:`, queueId)
    const queueItem = TransactionQueueService.getInstance()
      .getQueue()
      .find((item) => item.id === queueId)
    if (!queueItem) {
      console.log(`${LOG_PREFIX} Queue item not found:`, queueId)
      return
    }

    // Create identity registry transaction object
    this._addTransaction({
      identityRegistryAction: identityRegistryAction, // Only include this field
      timestamp: queueItem.startTime,
      status: TRANSACTION_STATUS.PENDING as TransactionStatus,
      txHash: txHash || "",
      to: zkID, // Store the zkID as recipient
      queueId: queueId,
      detailedStatus: queueItem.status as QueueStatus,
      progress: queueItem.progress,
      startTime: queueItem.startTime,
      estimatedDuration: queueItem.estimatedDuration,
      description: queueItem.description,
    })
  }

  /**
   * Updates a transaction record with completion information
   * @param queueId The queue ID of the transaction to update
   * @param status The final status to set ('success' or 'failed')
   * @param completionTime The timestamp when the transaction completed
   */
  static updateTransactionCompletion(
    queueId: string,
    status: QueueStatus.SUCCESS | QueueStatus.FAILED = QueueStatus.SUCCESS,
    completionTime: number = Date.now(),
  ) {
    const currentAccount = AccountStorage.getCurrentAccount()
    if (!currentAccount) return

    const txIndex = currentAccount.transactions.findIndex((tx) => tx.queueId === queueId)
    if (txIndex >= 0) {
      currentAccount.transactions[txIndex].timestamp = completionTime
      currentAccount.transactions[txIndex].endTime = completionTime
      currentAccount.transactions[txIndex].status = status
      currentAccount.transactions[txIndex].queueId = undefined // Remove queueId to mark as no longer active
      AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
    }
  }

  //deprecated
  static updateTransactionCompletionForAccount(
    accountIndex: number,
    queueId: string,
    status: QueueStatus.SUCCESS | QueueStatus.FAILED = QueueStatus.SUCCESS,
    completionTime: number = Date.now(),
  ) {
    // Get the account by its index
    const account = AccountStorage.getAccount(accountIndex)
    if (!account) {
      console.error(
        `${LOG_PREFIX} Could not find account with index ${accountIndex} to update transaction completion`,
      )
      return
    }

    // Find the transaction by queue ID
    const txIndex = account.transactions.findIndex((tx) => tx.queueId === queueId)
    if (txIndex >= 0) {
      account.transactions[txIndex].timestamp = completionTime
      account.transactions[txIndex].endTime = completionTime
      account.transactions[txIndex].status = status
      account.transactions[txIndex].queueId = undefined // Remove queueId to mark as no longer active
      AccountStorage.updateAccount(account.completeAddress, account)
      console.log(
        `${LOG_PREFIX} Transaction ${queueId} marked as ${status} in account ${accountIndex}`,
      )
    } else {
      console.error(`${LOG_PREFIX} Transaction ${queueId} not found in account ${accountIndex}`)
    }
  }

  //deprecated
  public static addAccountCreationTransaction(
    action: AccountCreationAction,
    txHash: string,
    status: TransactionStatus = TRANSACTION_STATUS.PENDING as TransactionStatus,
    queueId?: string,
    accountAddress?: string,
    isDevMode?: boolean,
    hasEmail?: boolean,
    detailedStatus?: QueueStatus,
    progress?: number,
  ) {
    console.log(`${LOG_PREFIX} Adding account creation transaction:`, {
      action,
      txHash,
      status,
      queueId,
      accountAddress,
    })

    // If a queueId is provided, get the queue item to include its detailed information
    let queueItem: TransactionQueueItem | undefined
    if (queueId) {
      queueItem = TransactionQueueService.getInstance()
        .getQueue()
        .find((item) => item.id === queueId)
    }

    // Create account creation transaction object
    this._addTransaction({
      action,
      timestamp: Date.now(),
      status,
      txHash,
      queueId,
      accountAddress,
      isDevMode,
      hasEmail,
      detailedStatus: detailedStatus || (queueItem?.status as QueueStatus | undefined),
      progress: progress || queueItem?.progress,
      startTime: queueItem?.startTime || Date.now(),
      estimatedDuration: queueItem?.estimatedDuration,
      description:
        action === AccountActions.CREATE_ACCOUNT ? "Account Created" : "Account Imported",
    })
  }

  //DEPRECATED? its singleton
  // Disable active monitoring,
  public static disableMonitoring(): void {
    if (!this.isActivelyMonitoring) return

    this.isActivelyMonitoring = false
    console.log(`${LOG_PREFIX} Active monitoring disabled`)

    // Stop the background refresher
    this._stopBackgroundRefresh()
  }

  //DEPRECATED? do not need to disable monitoring
  // Stop background refresh
  private static _stopBackgroundRefresh(): void {
    if (this._refreshInterval) {
      clearInterval(this._refreshInterval)
      this._refreshInterval = null
    }
  }

  //DEPRECATED? do not need to check if actively monitoring
  // Check if actively monitoring
  public static isMonitoring(): boolean {
    return this.isActivelyMonitoring
  }
}
