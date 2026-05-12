import { QueueStatus, TokenActionEnum } from "@obsidion/sdk"
import {
  Transaction,
  TokenInTxService,
  TransactionStatus,
  TokenAction,
  EmailPaymentAction,
  TokenTransaction,
  FaucetTransaction,
  EmailPaymentTransaction,
  AccountCreationTransaction,
  AccountCreationAction,
  ContractCallTransaction,
  FaucetAction,
  AccountActions,
  AccountState,
} from "src/types"
import { AccountStorage, NetworkStorage } from "../../storages"
import { assert } from "ts-essentials"
import { TransactionQueueManager, TransactionQueueItem, createTransactionObject } from "./index"
import {
  TRANSACTION_PROGRESS,
  TRANSACTION_STATUS,
  QUEUE_STATUS,
  LOG_PREFIX,
  TRANSACTION_ACTIONS,
} from "./constants"
import { globalEventEmitter } from "../GlobalEventEmitter"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { TxHash, TxStatus } from "@aztec/stdlib/tx"

/**
 * Thrown by the incoming-transfer write methods when no account is currently
 * unlocked. The XMTP transfer receiver maps this to a deferred status so the
 * next poll re-attempts the write once the wallet is available again.
 */
export class NoAccountError extends Error {
  constructor() {
    super("No current account")
    this.name = "NoAccountError"
  }
}

/**
 * Minimal promise-chain async mutex. Serializes the receive-path
 * read-modify-write region around `AccountStorage.updateAccount`. Note: only
 * the three new incoming-transfer methods acquire this lock; the existing
 * outgoing-write paths (`addTokenTransaction`, `addFaucetTransaction`, etc.)
 * remain unguarded. Concurrent send + receive can still race through
 * `AccountStorage` itself — see plan Risks.
 */
class AsyncMutex {
  private chain: Promise<void> = Promise.resolve()
  async run<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.chain
    let release!: () => void
    this.chain = new Promise<void>((r) => {
      release = r
    })
    try {
      await prev
      return await fn()
    } finally {
      release()
    }
  }
}

export class TransactionStore {
  /** Serializes incoming-transfer writes (see `AsyncMutex` JSDoc above). */
  private static receiveWriteLock = new AsyncMutex()

  public static async getTransactions() {
    const currentAccount = await AccountStorage.get().getAccount()

    if (!currentAccount) {
      return []
    }

    // Check contract call statuses first
    await this.checkTxStatusFromNode(currentAccount)

    // Get transactions

    assert(currentAccount, "No account selected")
    return currentAccount.transactions
  }

  // Delegate to the factory pattern for cleaner code
  private static _createTransactionObject(
    params: Partial<
      | TokenTransaction
      | FaucetTransaction
      | EmailPaymentTransaction
      | AccountCreationTransaction
    >,
  ): Transaction | undefined {
    //moved the logic to the factory pattern
    return createTransactionObject(params)
  }

  // Then update _addTransaction to use this helper
  private static async _addTransaction(
    params: Partial<
      | TokenTransaction
      | FaucetTransaction
      | EmailPaymentTransaction
      | AccountCreationTransaction
    >,
  ) {
    const currentAccount = await AccountStorage.get().getAccount()
    assert(currentAccount, "No account selected")

    try {
      params.status = params.status
        ? params.status
        : (TRANSACTION_STATUS.PENDING as TransactionStatus)
      const transaction = this._createTransactionObject(params)
      if (transaction) {
        currentAccount.transactions.push(transaction)
        await AccountStorage.get().updateAccount(currentAccount)
      }
    } catch (error) {
      console.error(`${LOG_PREFIX} Failed to create transaction:`, error)
      // Re-throw to allow caller to handle the error
      throw error
    }
  }

  // Update all active transactions based on the current queue state
  public static async updateActiveTransactionsFromQueue(queue: TransactionQueueItem[]) {
    // Exit early if there are no queue items to process
    if (queue.length === 0) {
      return
    }

    const currentAccount = await AccountStorage.get().getAccount()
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
      await AccountStorage.get().updateAccount(currentAccount)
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
    assert(
      action === TokenActionEnum.SEND || action === TokenActionEnum.RECEIVE,
      "Action must be a valid token action",
    )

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
      queueItem = TransactionQueueManager.getInstance()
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
      queueItem = TransactionQueueManager.getInstance()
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

  public static async clearTransactions() {
    const currentAccount = await AccountStorage.get().getAccount()
    assert(currentAccount, "No account selected")
    currentAccount.transactions = []
    await AccountStorage.get().updateAccount(currentAccount)
  }

  public static createEmailPaymentTransaction(
    queueId: string,
    txHash: string,
    emailAction: EmailPaymentAction,
    token?: TokenInTxService | null,
    recipient?: string,
    payToEmailSecret?: string,
    obsidionAccountAddress?: string,
    partialAddress?: string,
    tokenAddress?: string,
    paylink?: string,
  ) {
    const queueItem = TransactionQueueManager.getInstance()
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
      payToEmailSecret,
      obsidionAccountAddress,
      partialAddress,
      tokenAddress,
      paylink,
    })
  }

  // Check status of pending contract call transactions using node.getTxReceipt
  public static async checkTxStatusFromNode(currentAccount: AccountState) {
    // Find pending ContractCall transactions without queueId
    const pendingTxs = currentAccount.transactions.filter(
      (tx) =>
        tx.status === TRANSACTION_STATUS.PENDING ||
        tx.detailedStatus === QueueStatus.PENDING ||
        tx.detailedStatus === QueueStatus.MINING,
    ) as ContractCallTransaction[]

    if (pendingTxs.length === 0) return

    try {
      // Get node instance to query transaction receipts
      const network = await NetworkStorage.get().getNetwork()
      const node = createAztecNodeClient(network.nodeUrl)

      for (const tx of pendingTxs) {
        if (tx.txHash) {
          try {
            const txHash = TxHash.fromString(tx.txHash)
            const receipt = await node.getTxReceipt(txHash)

            // Update status based on receipt
            // TODO: Need to decide what status is the best
            if (receipt.status === TxStatus.CHECKPOINTED) {
              this.updateContractCallTransaction(
                currentAccount,
                tx.txHash,
                TRANSACTION_STATUS.SUCCESS as "success",
              )
            } else if (receipt.status === TxStatus.DROPPED) {
              this.updateContractCallTransaction(
                currentAccount,
                tx.txHash,
                TRANSACTION_STATUS.FAILED as "failed",
              )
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
  private static async updateContractCallTransaction(
    currentAccount: AccountState,
    txHash: string,
    status: "success" | "failed",
  ) {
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
        queueId: undefined, // Remove queueId to mark as no longer active
      }

      await AccountStorage.get().updateAccount(currentAccount)

      // Dispatch account update event to trigger UI refresh
      globalEventEmitter.emitAccountUpdated()
    }
  }

  /**
   * Updates a transaction record with completion information
   * @param queueId The queue ID of the transaction to update
   * @param status The final status to set ('success' or 'failed')
   * @param completionTime The timestamp when the transaction completed
   */
  static async updateTransactionCompletion(
    queueId: string,
    status: QueueStatus.SUCCESS | QueueStatus.FAILED = QueueStatus.SUCCESS,
    completionTime: number = Date.now(),
  ) {
    const currentAccount = await AccountStorage.get().getAccount()
    if (!currentAccount) return

    const txIndex = currentAccount.transactions.findIndex((tx) => tx.queueId === queueId)
    if (txIndex >= 0) {
      currentAccount.transactions[txIndex].timestamp = completionTime
      currentAccount.transactions[txIndex].endTime = completionTime
      currentAccount.transactions[txIndex].status = status
      currentAccount.transactions[txIndex].queueId = undefined // Remove queueId to mark as no longer active
      await AccountStorage.get().updateAccount(currentAccount)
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
      queueItem = TransactionQueueManager.getInstance()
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

  /**
   * Look up a `TokenTransaction` in the current account by `txHash`.
   * Returns `null` if no matching token row exists.
   * Acquires the receive-write lock so the read is consistent with concurrent
   * `addIncomingTokenTransaction` / `enrichIncomingTokenTransaction` writes
   * from the same process.
   */
  public static async findByTxHash(txHash: string): Promise<TokenTransaction | null> {
    return TransactionStore.receiveWriteLock.run(async () => {
      const currentAccount = await AccountStorage.get().getAccount()
      if (!currentAccount) throw new NoAccountError()
      const match = currentAccount.transactions.find(
        (tx) =>
          tx.txHash === txHash &&
          (tx.action === TokenActionEnum.SEND || tx.action === TokenActionEnum.RECEIVE),
      )
      return (match as TokenTransaction | undefined) ?? null
    })
  }

  /**
   * Insert a new incoming `TokenTransaction` with `action: "receive"`.
   * `from` is the sender's tag or raw L2 address; `to` is the current
   * account. Produced row has `status: "success"` because the verifier
   * confirmed on-chain inclusion before this is called.
   *
   * Idempotent by `txHash`: a concurrent or repeat call for the same
   * txHash short-circuits to the existing row and returns
   * `{ tx, inserted: false }`. First-writer wins — second writer's
   * sender / memo data is discarded so a malicious peer cannot
   * overwrite the legitimate sender's attribution.
   *
   * On a fresh insert, emits `globalEventEmitter.receiveWritten`
   * after `updateAccount` resolves. Listener exceptions are caught
   * and swallowed so listener health is never load-bearing on store
   * write success.
   */
  public static async addIncomingTokenTransaction(input: {
    txHash: string
    from: string
    senderL2Address: string
    to: string
    token: TokenInTxService
    timestamp: number
    memo?: string
    xmtpMessageId?: string
  }): Promise<{ tx: TokenTransaction; inserted: boolean }> {
    return TransactionStore.receiveWriteLock.run(async () => {
      const currentAccount = await AccountStorage.get().getAccount()
      if (!currentAccount) throw new NoAccountError()

      // In-lock idempotency check. Catches the cross-writer race where
      // two callers (driver + open-DM hook, or two driver paths) both
      // passed an earlier pre-lock dedup check.
      const existing = currentAccount.transactions.find(
        (tx) => tx.action === TokenActionEnum.RECEIVE && tx.txHash === input.txHash,
      )
      if (existing) {
        return { tx: existing as TokenTransaction, inserted: false }
      }

      const transaction: TokenTransaction = {
        action: TokenActionEnum.RECEIVE,
        token: input.token,
        timestamp: input.timestamp,
        status: TRANSACTION_STATUS.SUCCESS as TransactionStatus,
        txHash: input.txHash,
        from: input.from,
        to: input.to,
        senderL2Address: input.senderL2Address,
        memo: input.memo,
        xmtpMessageId: input.xmtpMessageId,
      }

      currentAccount.transactions.push(transaction)
      await AccountStorage.get().updateAccount(currentAccount)

      // Emit *after* the persistence resolves so listeners can rely on
      // the row being readable. Listener errors must not propagate out
      // of the lock callback — they would otherwise make this function
      // reject after the row was already written, breaking the caller's
      // accepted/duplicate accounting.
      try {
        globalEventEmitter.emitReceiveWritten(transaction)
      } catch (err) {
        console.warn("[TransactionStore] receiveWritten listener threw:", err)
      }

      return { tx: transaction, inserted: true }
    })
  }

}
