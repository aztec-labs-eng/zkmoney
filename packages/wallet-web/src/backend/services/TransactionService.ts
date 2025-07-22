import {
  Transaction,
  TokenInTxService,
  TransactionStatus,
  TokenAction,
  DetailedTransactionStatus,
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

export class TransactionService {
  private static txQueueListenerAdded = false
  private static isActivelyMonitoring = false
  private static _refreshInterval: ReturnType<typeof setInterval> | null = null

  // Add a static initializer to run when the module is loaded
  private static _staticInitializer = (() => {
    if (process.env.NODE_ENV === "production") {
      console.log("[TransactionService] Production mode, initializing")
      TransactionService.initialize()
    }
    return true
  })()

  // Method to enable/disable verbose logging
  private static verboseLogging = false

  // Method to enable/disable verbose logging
  public static setVerboseLogging(verbose: boolean) {
    this.verboseLogging = verbose
  }

  // Internal logging helper that respects the verbose setting
  private static log(message: string, ...args: any[]) {
    if (this.verboseLogging) {
      console.log(`[TransactionService] ${message}`, ...args)
    }
  }

  // Add initialization method to set up listeners
  public static initialize() {
    console.log("[TransactionService] Initializing...")

    // Always set up the listener when initializing
    if (!this.txQueueListenerAdded) {
      const txQueueService = TransactionQueueService.getInstance()

      // Listen for transaction completions
      txQueueService.onTransactionComplete((queueItem) => {
        // Process all transaction complete events
        this.updateTransactionFromQueue(queueItem)
      })

      // Listen for queue updates to maintain real-time status
      txQueueService.on("queueUpdated", (queue: TransactionQueueItem[]) => {
        if (!this.isActivelyMonitoring) return

        // Only process updates for active transactions
        const hasActiveTransactions = queue.some(
          (item) => item.status !== "success" && item.status !== "failed",
        )

        if (hasActiveTransactions) {
          this.updateActiveTransactionsFromQueue(queue)
        }
      })

      this.txQueueListenerAdded = true
    }
  }

  public static async getTransactions() {
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    return currentAccount.transactions
  }

  // Use a helper function to determine the transaction type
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
    // For AccountCreationTransaction
    if (
      "action" in params &&
      (params.action === "create_account" || params.action === "import_account")
    ) {
      return {
        ...params,
        action: params.action as AccountCreationAction,
      } as AccountCreationTransaction
    }

    // For TokenTransaction
    if (
      "action" in params &&
      params.action &&
      typeof params.action === "string" &&
      ["send", "shield", "unshield", "redeem", "mint", "burn"].includes(params.action)
    ) {
      if ("token" in params && !params.token) {
        console.error("[TransactionService] Token transaction missing token object")
        throw new Error("Token transaction requires a token object")
      }

      return {
        ...params,
        action: params.action as TokenAction,
        token: ("token" in params ? params.token : undefined) as TokenInTxService,
      } as TokenTransaction
    }

    // For FaucetTransaction
    if ("action" in params && params.action === "faucet") {
      if (!params.token) {
        console.error("[TransactionService] Faucet transaction missing token object")
        throw new Error("Faucet transaction requires a token object")
      }

      return {
        ...params,
        action: "faucet" as FaucetAction,
        token: params.token as TokenInTxService,
      } as FaucetTransaction
    }

    // For EmailPaymentTransaction
    if ("emailPaymentAction" in params) {
      return {
        ...params,
        action: params.emailPaymentAction as EmailPaymentAction,
        emailPaymentAction: params.emailPaymentAction,
      } as EmailPaymentTransaction
    }

    // For EmailRegistryTransaction
    if ("emailRegistryAction" in params) {
      return {
        ...params,
        emailRegistryAction: params.emailRegistryAction,
      } as EmailRegistryTransaction
    }

    // For IdentityRegistryTransaction
    if ("identityRegistryAction" in params) {
      return {
        ...params,
        identityRegistryAction: params.identityRegistryAction,
      } as IdentityRegistryTransaction
    }

    // Provide a more detailed error message to help diagnose issues
    return undefined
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
      console.error("[TransactionService] Failed to create transaction:", error)
      // Re-throw to allow caller to handle the error
      throw error
    }
  }

  // Create or update transaction based on queue item
  private static updateTransactionFromQueue(queueItem: TransactionQueueItem) {
    console.log(
      "[TransactionService] Updating transaction from queue item:",
      queueItem.id,
      "with txHash:",
      queueItem.txHash,
    )
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")

    // Try to find an existing transaction with this queue ID
    const existingTxIndex = currentAccount.transactions.findIndex(
      (tx) => tx.queueId === queueItem.id,
    )

    console.log("[TransactionService] Existing transaction found:", existingTxIndex >= 0)

    if (existingTxIndex >= 0) {
      // Update the existing transaction
      const tx = currentAccount.transactions[existingTxIndex]

      // Map queue status to transaction status
      const status: TransactionStatus =
        queueItem.status === "success"
          ? "success"
          : queueItem.status === "failed"
          ? "failed"
          : "pending"

      // Update transaction details
      currentAccount.transactions[existingTxIndex] = {
        ...tx,
        status,
        detailedStatus: queueItem.status as DetailedTransactionStatus,
        progress: queueItem.progress,
        error: queueItem.error,
        txHash: queueItem.txHash || tx.txHash,
        endTime: queueItem.endTime,
      }

      // When transaction completes, remove the queueId to indicate it's no longer active
      if (queueItem.status === "success" || queueItem.status === "failed") {
        currentAccount.transactions[existingTxIndex].queueId = undefined
      }

      console.log(
        "[TransactionService] Updated transaction:",
        currentAccount.transactions[existingTxIndex],
      )
      AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
    } else if (queueItem.txHash) {
      // If this is a completed transaction we don't know about yet and it has a txHash,
      // add it as a generic transaction (this is a fallback)
      console.log(
        "[TransactionService] Creating new transaction from completed queue item with hash:",
        queueItem.txHash,
      )

      try {
        this._addTransaction({
          action: queueItem.description as TokenAction,
          token: undefined,
          timestamp: queueItem.startTime,
          status:
            queueItem.status === "success"
              ? "success"
              : queueItem.status === "failed"
              ? "failed"
              : "pending",
          txHash: queueItem.txHash,
          queueId: undefined, // No longer active
          detailedStatus: queueItem.status as DetailedTransactionStatus,
          progress: queueItem.progress,
          error: queueItem.error,
          startTime: queueItem.startTime,
          endTime: queueItem.endTime,
          estimatedDuration: queueItem.estimatedDuration,
        })
        console.log("[TransactionService] Successfully added transaction for:", queueItem.id)
      } catch (error) {
        console.error("[TransactionService] Failed to add transaction:", error)
      }
    } else {
      console.log("[TransactionService] Queue item has no txHash, skipping creation")
    }
  }

  // Update all active transactions based on the current queue state
  private static updateActiveTransactionsFromQueue(queue: TransactionQueueItem[]) {
    // Exit early if there are no queue items to process
    if (queue.length === 0) {
      return
    }

    const currentAccount = AccountStorage.getCurrentAccount()
    if (!currentAccount) {
      console.log("[TransactionService] No current account, skipping update")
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
              (queueItem.status === "success"
                ? "success"
                : queueItem.status === "failed"
                ? "failed"
                : "pending") ||
            tx.detailedStatus !== queueItem.status ||
            tx.progress !== queueItem.progress ||
            tx.error !== queueItem.error ||
            (queueItem.txHash && tx.txHash !== queueItem.txHash)

          if (needsUpdate) {
            console.log(
              "[TransactionService] Updating active transaction:",
              tx.queueId,
              "status:",
              queueItem.status,
            )

            // Map queue status to transaction status
            const status: TransactionStatus =
              queueItem.status === "success"
                ? "success"
                : queueItem.status === "failed"
                ? "failed"
                : "pending"

            // Update transaction with the latest queue information
            currentAccount.transactions[index] = {
              ...tx,
              status,
              detailedStatus: queueItem.status as DetailedTransactionStatus,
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
      console.log("[TransactionService] Active transactions updated:", activeTransactions)
      AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
    }
  }

  // Create a transaction that is linked to a queue item
  // public static createQueueLinkedTransaction(
  //   queueId: string,
  //   txHash?: string,
  //   action: TokenAction = "",
  //   token: TokenInTxService | null = null,
  //   recipient?: string
  // ) {
  //   console.log("[TransactionService] Creating queue-linked transaction:", queueId)
  //   const queueItem = TransactionQueueService.getInstance().getQueue().find(item => item.id === queueId);
  //   if (!queueItem) {
  //     console.log("[TransactionService] Queue item not found:", queueId)
  //     return;
  //   }

  //   // Create initial transaction object with appropriate type based on available data
  //   if (token && action) {
  //     // If we have both token and action, create a TokenTransaction
  //     this._addTransaction({
  //       action,
  //       token,
  //       timestamp: queueItem.startTime,
  //       status: "pending",
  //       txHash: txHash || "",
  //       to: recipient,
  //       queueId: queueId,
  //       detailedStatus: queueItem.status as DetailedTransactionStatus,
  //       progress: queueItem.progress,
  //       startTime: queueItem.startTime,
  //       estimatedDuration: queueItem.estimatedDuration,
  //       description: queueItem.description
  //     });
  //   } else {
  //     // Otherwise create a minimal transaction without token/action
  //     this._addTransaction({
  //       timestamp: queueItem.startTime,
  //       status: "pending",
  //       txHash: txHash || "",
  //       to: recipient,
  //       queueId: queueId,
  //       detailedStatus: queueItem.status as DetailedTransactionStatus,
  //       progress: queueItem.progress,
  //       startTime: queueItem.startTime,
  //       estimatedDuration: queueItem.estimatedDuration,
  //       description: queueItem.description
  //     });
  //   }
  // }

  public static addNonTokenTransaction(transaction: Transaction) {
    console.log("[TransactionService] Adding non-token transaction:", transaction)

    // Create a minimal transaction with common properties
    this._addTransaction({
      timestamp: Date.now(),
      status: transaction.status,
      txHash: transaction.txHash,
      queueId: transaction.queueId,
      detailedStatus: transaction.detailedStatus,
      progress: transaction.progress,
      error: transaction.error,
      startTime: transaction.startTime,
      endTime: transaction.endTime,
      estimatedDuration: transaction.estimatedDuration,
    })
  }

  public static addAccountCreationTransaction(
    action: AccountCreationAction,
    txHash: string,
    status: TransactionStatus = "pending",
    queueId?: string,
    accountAddress?: string,
    isDevMode?: boolean,
    hasEmail?: boolean,
    detailedStatus?: DetailedTransactionStatus,
    progress?: number,
  ) {
    console.log("[TransactionService] Adding account creation transaction:", {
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
      detailedStatus:
        detailedStatus || (queueItem?.status as DetailedTransactionStatus | undefined),
      progress: progress || queueItem?.progress,
      startTime: queueItem?.startTime || Date.now(),
      estimatedDuration: queueItem?.estimatedDuration,
      description: action === "create_account" ? "Account Created" : "Account Imported",
    })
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

    console.log("[TransactionService] Adding token transaction:", {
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
      console.log("[TransactionService] Setting hasUnknownAmount flag to true for", token.symbol)
      token.hasUnknownAmount = true
    }

    console.log("[TransactionService] Final token data:", {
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
      detailedStatus: queueItem?.status as DetailedTransactionStatus | undefined,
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

    console.log("[TransactionService] Adding faucet transaction:", {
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
      action: "faucet", // Using our new action type
      token,
      timestamp: Date.now(),
      status,
      txHash: txHash,
      queueId,
      detailedStatus: queueItem?.status as DetailedTransactionStatus | undefined,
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

  // Enable active monitoring
  public static enableMonitoring(): void {
    if (this.isActivelyMonitoring) return

    this.isActivelyMonitoring = true
    console.log("[TransactionService] Active monitoring enabled")

    // Make sure service is initialized
    this.initialize()

    // Start background refresh when monitoring is active
    if (!this._refreshInterval) {
      this._refreshInterval = setInterval(() => {
        if (!this.isActivelyMonitoring) {
          this._stopBackgroundRefresh()
          return
        }

        // Get the current transaction queue
        const queue = TransactionQueueService.getInstance().getQueue()

        // Update active transactions based on queue state
        this.updateActiveTransactionsFromQueue(queue)

        // Ensure all queue items have corresponding transactions
        // this._ensureAllQueueItemsHaveTransactions(queue);

        // Check transaction statuses with txHash but still pending
        this.checkTransactionStatuses()
      }, 5000) // Check every 5 seconds
    }
  }

  // Disable active monitoring
  public static disableMonitoring(): void {
    if (!this.isActivelyMonitoring) return

    this.isActivelyMonitoring = false
    console.log("[TransactionService] Active monitoring disabled")

    // Stop the background refresher
    this._stopBackgroundRefresh()
  }

  // Stop background refresh
  private static _stopBackgroundRefresh(): void {
    if (this._refreshInterval) {
      clearInterval(this._refreshInterval)
      this._refreshInterval = null
    }
  }

  // Refresh active transactions in the background
  private static _refreshActiveTransactions(): void {
    if (!this.isActivelyMonitoring) return

    console.log("[TransactionService] Refreshing active transactions")

    // Get the current transaction queue
    const queue = TransactionQueueService.getInstance().getQueue()

    // Update active transactions based on queue state
    this.updateActiveTransactionsFromQueue(queue)

    // Force check and potentially add any missing queue items that should be in transactions
    // this._ensureAllQueueItemsHaveTransactions(queue);
  }

  // Check if actively monitoring
  public static isMonitoring(): boolean {
    return this.isActivelyMonitoring
  }

  // // Make sure all queue items have corresponding transactions
  // private static _ensureAllQueueItemsHaveTransactions(queue: TransactionQueueItem[]): void {
  //   const currentAccount = AccountStorage.getCurrentAccount();
  //   if (!currentAccount) return;

  //   // Find queue items that don't have a corresponding transaction
  //   const existingQueueIds = currentAccount.transactions
  //     .filter(tx => tx.queueId)
  //     .map(tx => tx.queueId);

  //   const missingQueueItems = queue.filter(item =>
  //     !existingQueueIds.includes(item.id) &&
  //     item.status !== "success" &&
  //     item.status !== "failed"
  //   );

  //   // Create transactions for any missing queue items
  //   if (missingQueueItems.length > 0) {
  //     console.log("[TransactionService] Found missing transactions for queue items:", missingQueueItems.length);

  //     missingQueueItems.forEach(item => {
  //       console.log("[TransactionService] Creating missing transaction for queue item:", item.id);
  //       this.createQueueLinkedTransaction(item.id, item.txHash);
  //     });
  //   }
  // }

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
    console.log("[TransactionService] Creating email payment transaction:", queueId)
    const queueItem = TransactionQueueService.getInstance()
      .getQueue()
      .find((item) => item.id === queueId)
    if (!queueItem) {
      console.log("[TransactionService] Queue item not found:", queueId)
      return
    }

    // Create email payment transaction object
    this._addTransaction({
      emailPaymentAction: emailAction, // Set the email-specific action
      token: token || undefined, // Use undefined instead of null
      timestamp: queueItem.startTime,
      status: "pending",
      txHash: txHash || "",
      to: recipient,
      queueId: queueId,
      detailedStatus: queueItem.status as DetailedTransactionStatus,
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
      (tx) => tx.status === "pending" && tx.queueId,
    )

    // Check if any completed transactions weren't updated
    pendingTransactions.forEach((tx) => {
      if (tx.txHash && tx.queueId) {
        const queueItem = queueItems.find((item) => item.id === tx.queueId)

        // If we have a txHash but queue is pending/missing, update to success
        if (!queueItem || queueItem.status === "pending") {
          console.log(
            `[TransactionService] Transaction ${tx.txHash} has hash but queue status is pending`,
          )
          txQueueService.updateStatus(tx.queueId, "success", 100, undefined, tx.txHash)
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
        tx.status === "pending" && !tx.queueId && "action" in tx && tx.action === "contract_call",
    ) as ContractCallTransaction[]

    if (pendingContractCalls.length === 0) return

    console.log(
      `[TransactionService] Checking status of ${pendingContractCalls.length} pending contract call transactions`,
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

            console.log(`[TransactionService] Transaction ${tx.txHash} status: ${receipt.status}`)

            // Update status based on receipt
            if (receipt.status === TxStatus.SUCCESS) {
              this.updateContractCallTransaction(tx.txHash, "success")
            } else if (
              receipt.status === TxStatus.APP_LOGIC_REVERTED ||
              receipt.status === TxStatus.TEARDOWN_REVERTED ||
              receipt.status === TxStatus.BOTH_REVERTED ||
              receipt.status === TxStatus.DROPPED
            ) {
              this.updateContractCallTransaction(tx.txHash, "failed")
            }
            // If still PENDING, leave it as is
          } catch (error) {
            // Transaction might not be found yet, which is normal for very recent transactions
            console.log(
              `[TransactionService] Could not get receipt for ${tx.txHash}:`,
              error instanceof Error ? error.message : error,
            )
          }
        }
      }
    } catch (error) {
      console.error("[TransactionService] Error checking contract call statuses:", error)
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
        detailedStatus: status,
        endTime: Date.now(),
        progress: 100,
      }

      AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
      console.log(`[TransactionService] ContractCall transaction ${txHash} updated to ${status}`)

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
    console.log("[TransactionService] Creating email registry transaction:", queueId)
    const queueItem = TransactionQueueService.getInstance()
      .getQueue()
      .find((item) => item.id === queueId)
    if (!queueItem) {
      console.log("[TransactionService] Queue item not found:", queueId)
      return
    }

    // Create email registry transaction object
    this._addTransaction({
      emailRegistryAction: emailAction, // Only include this field
      timestamp: queueItem.startTime,
      status: "pending",
      txHash: txHash || "",
      to: email, // Store the email address as recipient
      queueId: queueId,
      detailedStatus: queueItem.status as DetailedTransactionStatus,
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
    console.log("[TransactionService] Creating identity registry transaction:", queueId)
    const queueItem = TransactionQueueService.getInstance()
      .getQueue()
      .find((item) => item.id === queueId)
    if (!queueItem) {
      console.log("[TransactionService] Queue item not found:", queueId)
      return
    }

    // Create identity registry transaction object
    this._addTransaction({
      identityRegistryAction: identityRegistryAction, // Only include this field
      timestamp: queueItem.startTime,
      status: "pending",
      txHash: txHash || "",
      to: zkID, // Store the zkID as recipient
      queueId: queueId,
      detailedStatus: queueItem.status as DetailedTransactionStatus,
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
    status: "success" | "failed" = "success",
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

  static updateTransactionCompletionForAccount(
    accountIndex: number,
    queueId: string,
    status: "success" | "failed" = "success",
    completionTime: number = Date.now(),
  ) {
    // Get the account by its index
    const account = AccountStorage.getAccount(accountIndex)
    if (!account) {
      console.error(
        `[TransactionService] Could not find account with index ${accountIndex} to update transaction completion`,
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
        `[TransactionService] Transaction ${queueId} marked as ${status} in account ${accountIndex}`,
      )
    } else {
      console.error(
        `[TransactionService] Transaction ${queueId} not found in account ${accountIndex}`,
      )
    }
  }
}
