import { Transaction, TokenInTxService, TransactionStatus, TokenAction, DetailedTransactionStatus, EmailPaymentAction, EmailRegistryAction, IdentityRegistryAction } from "src/types"
import { AccountStorage } from "./storages"
import { assert } from "ts-essentials"
import { TransactionQueueService, TransactionQueueItem } from "./TransactionQueueService"

export class TransactionService {
  private static txQueueListenerAdded = false;

  // Add a static initializer to run when the module is loaded
  private static _staticInitializer = (() => {
    // Only enable automatic initialization in production
    // In development, we'll explicitly call initialize when needed
    if (process.env.NODE_ENV === 'production') {
      console.log("[TransactionService] Static initializer in production mode, initializing")
      TransactionService.initialize();
    } else {
      console.log("[TransactionService] Development mode, waiting for explicit initialization")
    }
    return true;
  })();

  // Configure whether to use verbose logging
  private static verboseLogging = false;
  
  // Method to enable/disable verbose logging
  public static setVerboseLogging(verbose: boolean) {
    this.verboseLogging = verbose;
  }
  
  // Internal logging helper that respects the verbose setting
  private static log(message: string, ...args: any[]) {
    if (this.verboseLogging) {
      console.log(`[TransactionService] ${message}`, ...args);
    }
  }

  // Add a debug function to log all transactions
  public static logAllTransactions() {
    this.log("Logging all transactions");
    const currentAccount = AccountStorage.getCurrentAccount();
    if (!currentAccount) {
      this.log("No current account, no transactions to log");
      return;
    }
    
    const allTxs = currentAccount.transactions;
    const activeTxs = allTxs.filter(tx => tx.queueId);
    
    console.log(`[TransactionService] Total transactions: ${allTxs.length}`);
    console.log(`[TransactionService] Active transactions: ${activeTxs.length}`);
    
    if (activeTxs.length > 0) {
      console.log("[TransactionService] Active transaction details:", 
                 activeTxs.map(tx => ({
                   id: tx.queueId,
                   status: tx.status,
                   detailed: tx.detailedStatus,
                   progress: tx.progress,
                   txHash: tx.txHash
                 })));
    }
  }

  // Add initialization method to set up listeners
  public static initialize() {
    console.log("[TransactionService] Initializing...")
    
    // Always set up the listener when initializing (even if it was set before)
    // This ensures proper connectivity even if the service was disconnected
    if (!this.txQueueListenerAdded) {
      console.log("[TransactionService] Setting up queue listeners")
      const txQueueService = TransactionQueueService.getInstance();
      
      // Listen for transaction completions - these are important events and should always trigger an update
      txQueueService.onTransactionComplete((queueItem) => {
        console.log("[TransactionService] Transaction complete event received:", queueItem.id, queueItem.status)
        // Process all transaction complete events regardless of monitoring state
        this.updateTransactionFromQueue(queueItem);
      });

      // Listen for queue updates to maintain real-time status
      txQueueService.on("queueUpdated", (queue: TransactionQueueItem[]) => {
        console.log("[TransactionService] Queue updated event received, items:", queue.length)
        
        // Skip processing if not actively monitoring
        if (!this.isActivelyMonitoring) {
          console.log("[TransactionService] Skipping update due to inactive monitoring")
          return;
        }
        
        // Always process updates for active transactions
        const hasActiveTransactions = queue.some(item => 
          item.status !== "success" && item.status !== "failed"
        );
        
        if (hasActiveTransactions) {
          this.updateActiveTransactionsFromQueue(queue);
        }
      });
      
      this.txQueueListenerAdded = true;
    } else {
      console.log("[TransactionService] Listeners already initialized")
    }
  }

  public static async getTransactions() {
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    return currentAccount.transactions
  }

  private static _addTransaction(transaction: Transaction) {
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")

    currentAccount.transactions.push(transaction)
    AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
  }

  // Create or update transaction based on queue item
  private static updateTransactionFromQueue(queueItem: TransactionQueueItem) {
    console.log("[TransactionService] Updating transaction from queue item:", queueItem.id)
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")

    // Try to find an existing transaction with this queue ID
    const existingTxIndex = currentAccount.transactions.findIndex(
      tx => tx.queueId === queueItem.id
    );

    console.log("[TransactionService] Existing transaction found:", existingTxIndex >= 0)

    if (existingTxIndex >= 0) {
      // Update the existing transaction
      const tx = currentAccount.transactions[existingTxIndex];
      
      // Map queue status to transaction status
      const status: TransactionStatus = 
        queueItem.status === "success" ? "success" : 
        queueItem.status === "failed" ? "failed" : "pending";
      
      // Update transaction details
      currentAccount.transactions[existingTxIndex] = {
        ...tx,
        status,
        detailedStatus: queueItem.status as DetailedTransactionStatus,
        progress: queueItem.progress,
        error: queueItem.error,
        txHash: queueItem.txHash || tx.txHash,
        endTime: queueItem.endTime,
      };

      // When transaction completes, remove the queueId to indicate it's no longer active
      if (queueItem.status === "success" || queueItem.status === "failed") {
        currentAccount.transactions[existingTxIndex].queueId = undefined;
      }
      
      console.log("[TransactionService] Updated transaction:", currentAccount.transactions[existingTxIndex])
      AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount);
    } else if (queueItem.txHash) {
      // If this is a completed transaction we don't know about yet and it has a txHash,
      // add it as a generic transaction (this is a fallback)
      console.log("[TransactionService] Creating new transaction from completed queue item with hash:", queueItem.txHash)
      
      try {
        this._addTransaction({
          action: "",
          token: null,
          timestamp: queueItem.startTime,
          status: queueItem.status === "success" ? "success" : 
                 queueItem.status === "failed" ? "failed" : "pending",
          txHash: queueItem.txHash,
          queueId: undefined, // No longer active
          detailedStatus: queueItem.status as DetailedTransactionStatus,
          progress: queueItem.progress,
          error: queueItem.error,
          startTime: queueItem.startTime,
          endTime: queueItem.endTime,
          estimatedDuration: queueItem.estimatedDuration
        });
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
      return;
    }

    const currentAccount = AccountStorage.getCurrentAccount()
    if (!currentAccount) {
      console.log("[TransactionService] No current account, skipping update")
      return;
    }

    // Check if there are any active transactions before proceeding
    const activeTxIds = currentAccount.transactions
      .filter(tx => tx.queueId)
      .map(tx => tx.queueId as string);
      
    if (activeTxIds.length === 0) {
      return; // No active transactions to update
    }

    let hasUpdates = false;
    let activeTransactions = 0;

    // Update all transactions that have an active queueId
    currentAccount.transactions.forEach((tx, index) => {
      if (tx.queueId) {
        activeTransactions++;
        const queueItem = queue.find(item => item.id === tx.queueId);
        
        if (queueItem) {
          // Only update if something has actually changed
          const needsUpdate = 
            tx.status !== (queueItem.status === "success" ? "success" : 
                          queueItem.status === "failed" ? "failed" : "pending") ||
            tx.detailedStatus !== queueItem.status ||
            tx.progress !== queueItem.progress ||
            tx.error !== queueItem.error ||
            (queueItem.txHash && tx.txHash !== queueItem.txHash);
            
          if (needsUpdate) {
            console.log("[TransactionService] Updating active transaction:", tx.queueId, "status:", queueItem.status)
            
            // Map queue status to transaction status
            const status: TransactionStatus = 
              queueItem.status === "success" ? "success" : 
              queueItem.status === "failed" ? "failed" : "pending";
            
            // Update transaction with the latest queue information
            currentAccount.transactions[index] = {
              ...tx,
              status,
              detailedStatus: queueItem.status as DetailedTransactionStatus,
              progress: queueItem.progress,
              error: queueItem.error,
              txHash: queueItem.txHash || tx.txHash,
              endTime: queueItem.endTime,
            };
            
            hasUpdates = true;
          }
        }
      }
    });

    if (hasUpdates) {
      console.log("[TransactionService] Active transactions updated:", activeTransactions)
      AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount);
    }
  }

  // Create a transaction that is linked to a queue item
  public static createQueueLinkedTransaction(
    queueId: string,
    txHash?: string,
    action: TokenAction = "",
    token: TokenInTxService | null = null,
    recipient?: string
  ) {
    console.log("[TransactionService] Creating queue-linked transaction:", queueId)
    const queueItem = TransactionQueueService.getInstance().getQueue().find(item => item.id === queueId);
    if (!queueItem) {
      console.log("[TransactionService] Queue item not found:", queueId)
      return;
    }

    // Create initial transaction object
    const transaction: Transaction = {
      action,
      token,
      timestamp: queueItem.startTime,
      status: "pending",
      txHash: txHash || "",
      to: recipient,
      queueId: queueId,
      detailedStatus: queueItem.status as DetailedTransactionStatus,
      progress: queueItem.progress,
      startTime: queueItem.startTime,
      estimatedDuration: queueItem.estimatedDuration,
      description: queueItem.description
    };

    console.log("[TransactionService] Adding new transaction to history:", transaction)
    this._addTransaction(transaction);
    return transaction;
  }

  public static addNonTokenTransaction(transaction: Transaction) {
    console.log("[TransactionService] Adding non-token transaction:", transaction)
    // Updated assertion to allow empty action strings for non-token transactions from queue
    assert(!transaction.token, "Use addTokenTransaction for token transactions")
    
    this._addTransaction({
      action: "",
      token: null,
      timestamp: Date.now(),
      status: transaction.status,
      txHash: transaction.txHash,
      queueId: transaction.queueId,
      detailedStatus: transaction.detailedStatus,
      progress: transaction.progress,
      error: transaction.error,
      startTime: transaction.startTime,
      endTime: transaction.endTime,
      estimatedDuration: transaction.estimatedDuration
    })
  }

  public static addTokenTransaction(
    action: TokenAction,
    token: TokenInTxService | null,
    status: TransactionStatus,
    txHash: string,
    recipient?: string,
    queueId?: string
  ) {
    assert(token, "Token must be provided")
    assert(action !== "", "Action must be token related")

    // If a queueId is provided, get the queue item to include its detailed information
    let queueItem: TransactionQueueItem | undefined;
    if (queueId) {
      queueItem = TransactionQueueService.getInstance().getQueue().find(item => item.id === queueId);
    }

    this._addTransaction({
      action,
      token,
      timestamp: Date.now(),
      status,
      txHash: "0x" + txHash,
      to: recipient,
      queueId,
      detailedStatus: queueItem?.status as DetailedTransactionStatus | undefined,
      progress: queueItem?.progress,
      error: queueItem?.error,
      startTime: queueItem?.startTime,
      endTime: queueItem?.endTime,
      estimatedDuration: queueItem?.estimatedDuration
    })
  }

  public static clearTransactions() {
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    currentAccount.transactions = []
    AccountStorage.updateAccount(currentAccount.completeAddress, currentAccount)
  }

  // Flag to indicate if the service should be actively monitoring
  private static isActivelyMonitoring = false;
  
  // Enable active monitoring
  public static enableMonitoring(): void {
    if (this.isActivelyMonitoring) return;
    
    this.isActivelyMonitoring = true;
    console.log("[TransactionService] Active monitoring enabled");
    
    // Make sure service is initialized
    this.initialize();
    
    // Set up a background refresher when monitoring is active
    if (!this._refreshInterval) {
      console.log("[TransactionService] Starting background refresh");
      this._startBackgroundRefresh();
    }
    
    // Immediately refresh active transactions when monitoring is enabled
    // This ensures any pending transactions are immediately visible
    this._refreshActiveTransactions();
  }
  
  // Disable active monitoring
  public static disableMonitoring(): void {
    if (!this.isActivelyMonitoring) return;
    
    this.isActivelyMonitoring = false;
    console.log("[TransactionService] Active monitoring disabled");
    
    // Stop the background refresher
    if (this._refreshInterval) {
      console.log("[TransactionService] Stopping background refresh");
      this._stopBackgroundRefresh();
    }
  }
  
  // Background refresh interval
  private static _refreshInterval: ReturnType<typeof setInterval> | null = null;
  
  // Start background refresh for active transactions
  private static _startBackgroundRefresh(): void {
    // Clear any existing interval first
    this._stopBackgroundRefresh();
    
    // Set up a new refresh interval
    this._refreshInterval = setInterval(() => {
      if (!this.isActivelyMonitoring) {
        this._stopBackgroundRefresh();
        return;
      }
      
      // Check for active transactions and update them
      this._refreshActiveTransactions();
    }, 5000); // Check every 5 seconds
  }
  
  // Stop background refresh
  private static _stopBackgroundRefresh(): void {
    if (this._refreshInterval) {
      clearInterval(this._refreshInterval);
      this._refreshInterval = null;
    }
  }
  
  // Refresh active transactions in the background
  private static _refreshActiveTransactions(): void {
    if (!this.isActivelyMonitoring) return;
    
    console.log("[TransactionService] Refreshing active transactions");
    
    // Get the current transaction queue
    const queue = TransactionQueueService.getInstance().getQueue();
    
    // Update active transactions based on queue state
    this.updateActiveTransactionsFromQueue(queue);
    
    // Force check and potentially add any missing queue items that should be in transactions
    this._ensureAllQueueItemsHaveTransactions(queue);
  }

  // Check if actively monitoring
  public static isMonitoring(): boolean {
    return this.isActivelyMonitoring;
  }

  // Make sure all queue items have corresponding transactions
  private static _ensureAllQueueItemsHaveTransactions(queue: TransactionQueueItem[]): void {
    const currentAccount = AccountStorage.getCurrentAccount();
    if (!currentAccount) return;
    
    // Find queue items that don't have a corresponding transaction
    const existingQueueIds = currentAccount.transactions
      .filter(tx => tx.queueId)
      .map(tx => tx.queueId);
      
    const missingQueueItems = queue.filter(item => 
      !existingQueueIds.includes(item.id) &&
      item.status !== "success" && 
      item.status !== "failed"
    );
    
    // Create transactions for any missing queue items
    if (missingQueueItems.length > 0) {
      console.log("[TransactionService] Found missing transactions for queue items:", missingQueueItems.length);
      
      missingQueueItems.forEach(item => {
        console.log("[TransactionService] Creating missing transaction for queue item:", item.id);
        this.createQueueLinkedTransaction(item.id, item.txHash);
      });
    }
  }

  public static createEmailPaymentTransaction(
    queueId: string,
    txHash: string,
    emailAction: EmailPaymentAction,
    token?: TokenInTxService | null,
    recipient?: string,
    // Add new optional parameters for paylink data
    escrowSecret?: string,
    kernelAccountAddress?: string,
    partialAddress?: string,
    paylink?: string
  ) {
    console.log("[TransactionService] Creating email payment transaction:", queueId)
    const queueItem = TransactionQueueService.getInstance().getQueue().find(item => item.id === queueId);
    if (!queueItem) {
      console.log("[TransactionService] Queue item not found:", queueId)
      return;
    }

    // Create email payment transaction object
    const transaction: Transaction = {
      action: "", // Empty action since this is not a TokenAction
      emailPaymentAction: emailAction, // Set the email-specific action
      token: token || null,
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
      // Add paylink data if available
      escrowSecret,
      kernelAccountAddress,
      partialAddress,
      paylink
    };

    console.log("[TransactionService] Adding new email payment to history:", transaction)
    this._addTransaction(transaction);
    return transaction;
  }

  public static createEmailRegistryTransaction(
    queueId: string,
    txHash: string,
    emailAction: EmailRegistryAction,
    email: string
  ) {
    console.log("[TransactionService] Creating email registry transaction:", queueId)
    const queueItem = TransactionQueueService.getInstance().getQueue().find(item => item.id === queueId);
    if (!queueItem) {
      console.log("[TransactionService] Queue item not found:", queueId)
      return;
    }

    // Create email registry transaction object
    const transaction: Transaction = {
      action: "", // Empty action since this is not a TokenAction
      emailRegistryAction: emailAction, // Set the email registry specific action
      token: null,
      timestamp: queueItem.startTime,
      status: "pending",
      txHash: txHash || "",
      to: email, // Store the email address as recipient
      queueId: queueId,
      detailedStatus: queueItem.status as DetailedTransactionStatus,
      progress: queueItem.progress,
      startTime: queueItem.startTime,
      estimatedDuration: queueItem.estimatedDuration,
      description: queueItem.description
    };

    console.log("[TransactionService] Adding new email registry transaction to history:", transaction)
    this._addTransaction(transaction);
    return transaction;
  }

  public static createIdentityRegistryTransaction(
    queueId: string,
    txHash: string,
    identityRegistryAction: IdentityRegistryAction,
    zkID: string
  ) {
    console.log("[TransactionService] Creating identity registry transaction:", queueId)
    const queueItem = TransactionQueueService.getInstance().getQueue().find(item => item.id === queueId);
    if (!queueItem) {
      console.log("[TransactionService] Queue item not found:", queueId)
      return;
    }

    // Create identity registry transaction object
    const transaction: Transaction = {
      action: "", // Empty action since this is not a TokenAction
      identityRegistryAction: identityRegistryAction, // Set the identity registry specific action
      token: null,
      timestamp: queueItem.startTime,
      status: "pending",
      txHash: txHash || "",
      to: zkID, // Store the zkID as recipient
      queueId: queueId,
      detailedStatus: queueItem.status as DetailedTransactionStatus,
      progress: queueItem.progress,
      startTime: queueItem.startTime,
      estimatedDuration: queueItem.estimatedDuration,
      description: queueItem.description
    };

    console.log("[TransactionService] Adding new identity registry transaction to history:", transaction)
    this._addTransaction(transaction);
    return transaction;
  }
}
