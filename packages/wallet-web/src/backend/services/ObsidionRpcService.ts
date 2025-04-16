import { EventEmitter } from "events" // Import EventEmitter
import { RpcRequestMap, RpcEventsMap } from "@shieldswap/wallet-sdk/internal"
import {
  UIManager,
  ExtraAddTokenParams,
  ExtraParams,
  ExtraRequestAccountsParams,
  ExtraSendTransactionParams,
  ExtraSimulateTxParams,
  requestAccounts,
  sendTransaction,
  simulateTransaction,
  addToken,
} from "src/backend"
import { TransactionQueueService } from "./TransactionQueueService"
import { TransactionService } from "./TransactionService"
import { AccountStorage } from "./storages/AccountStorage"
import { TokenInTxService, TokenAction } from "src/types/tokens"
import { Transaction } from "src/types/transactions"

type MethodKey = keyof typeof ObsidionRpcService.prototype.methodsMap

// First create a proper type for transaction parameters
type FunctionCall = {
  to: string;
  selector?: string;
  functionSignature?: string;
  args: string[];
  decimals?: number;
};

type TransactionParams = {
  from?: string;
  calls?: FunctionCall[];
};

export class ObsidionRpcService extends EventEmitter {
  // Extend EventEmitter
  queue: RpcQueueRequest[] = []
  private transactionQueueService: TransactionQueueService

  constructor(private uiManager?: UIManager) {
    super() // Call the parent class constructor
    // Initialize the transaction queue service
    this.transactionQueueService = TransactionQueueService.getInstance()
  }

  
    

  public async handleRpcRequest(request: RpcRequest, topic: string) {
    console.log(`Handling RPC request on topic ${topic}:`, request)

    try {
      // Create a queue item for this request
      const requestId = `${topic}-${request.id}`
      console.log("requestId: ", requestId)

      // Check if this is a duplicate request
      if (this.isDuplicateRequest(requestId)) {
        console.log(`Ignoring duplicate request ${requestId}`)
        return
      }

      const { promise, resolve, reject } = promiseWithResolvers<RpcResponse>()

      const queueItem: RpcQueueRequest = {
        requestId,
        rpcRequest: request,
        promise: { promise, resolve, reject },
      }

      // Add to the queue for processing by the UI
      this.queue.push(queueItem)

      // Notify listeners that the queue has been updated
      this.emit("queueUpdated", this.queue)

      console.log(`Added request to queue: ${requestId}, queue length: ${this.queue.length}`)

      // Only enable transaction monitoring for transaction-related requests
      if (request.method === 'aztec_sendTransaction') {
        // Ensure transaction service is monitoring to pick up status changes
        TransactionService.enableMonitoring()
        
        // For transaction requests, create a tracking record in Transaction Service immediately
        console.log(`Creating transaction tracking for ${requestId}`)
        
        // Get transaction params
        const params = request.params as unknown[];
        const txParams = params && params.length > 0 ? params[0] as TransactionParams : {};
        
        // Create an identifying record for this transaction
        const txId = `tx-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
        
        // Check if this is a token transfer by examining the function call
        let isTokenTransfer = false;
        let tokenAddress = "";
        let tokenAction = "";
        let recipient = "";
        let tokenAmount: number | "Unknown" = "Unknown";
        
        // Look for token transfer patterns in the calls
        if (txParams.calls && Array.isArray(txParams.calls) && txParams.calls.length > 0) {
          const call = txParams.calls[0];
          console.log("Processing call:", call);
          
          // Check if this is a transfer call based on function signature
          if (call.functionSignature && 
              (call.functionSignature.includes("transfer") || 
               call.functionSignature.includes("send"))) {
            isTokenTransfer = true;
            tokenAddress = call.to || "";
            tokenAction = "send";
            console.log("Detected token transfer, token address:", tokenAddress);
            
            // Try to extract recipient from function args if available
            if (call.args && Array.isArray(call.args) && call.args.length > 0) {
              recipient = call.args[0];
              console.log("Recipient:", recipient);
              
              // Try to extract amount from function args
              console.log("Extracted token amount:", tokenAmount);
            }
          }
        }
        
        // Store metadata for this transaction
        window.localStorage.setItem(`obsidion_tx_${txId}`, JSON.stringify({
          requestId,
          method: request.method,
          timestamp: Date.now(),
          params: txParams,
          topic,
          isTokenTransfer,
          tokenAddress,
          tokenAction,
          recipient,
          tokenAmount,
          completed: false
        }));
        
        // Use transaction polling cleanup
        this.setupTransactionCompletionPolling(txId, requestId);
        
        // Create a transaction record immediately
        if (isTokenTransfer && tokenAddress) {
          // Try to get unknown logo from any existing transactions with logos
          let unknownLogo = "";
          try {
            const currentAccount = AccountStorage.getCurrentAccount();
            if (currentAccount) {
              const txWithLogo = currentAccount.transactions.find((tx: Transaction) => 
                tx.token && tx.token.logo && tx.token.logo !== ""
              );
              
              if (txWithLogo && txWithLogo.token) {
                unknownLogo = txWithLogo.token.logo;
              }
            }
          } catch (logoError) {
            console.error("Error finding logo for unknown token:", logoError);
          }
          
        
          // First try to get token information from assets in localStorage
          let tokenInfo: TokenInTxService | null = null;
          
          try {
            // Check for token info in stored assets first
            const storedAssetsJson = localStorage.getItem("obsidion_assets");
            console.log("storedAssetsJson: ", storedAssetsJson);
            
            if (!storedAssetsJson) {
              console.error("No stored assets found in localStorage");
            } else {
              try {
                const storedAssets = JSON.parse(storedAssetsJson);
                console.log("Parsed stored assets:", storedAssets);
                
                if (!Array.isArray(storedAssets)) {
                  console.error("Stored assets is not an array:", storedAssets);
                } else {
                  // Find the matching asset by address
                  const normalizedTokenAddress = tokenAddress.toLowerCase();
                  console.log("Looking for token with address:", normalizedTokenAddress);
                  
                  const matchingAsset = storedAssets.find((asset: { 
                    address?: string; 
                    name?: string;
                    symbol?: string;
                    decimals?: number;
                    logo?: string;
                    price?: number;
                  }) => 
                    asset.address && asset.address.toLowerCase() === normalizedTokenAddress
                  );
                  
                  if (matchingAsset) {
                    console.log("Found token in stored assets:", matchingAsset);
                    // Make sure to use the correct decimals from the matching asset
                    const assetDecimals = matchingAsset.decimals || 18;
                    console.log("Asset decimals:", assetDecimals);
                    
                    tokenInfo = {
                      address: tokenAddress,
                      name: matchingAsset.name,
                      symbol: matchingAsset.symbol,
                      decimals: assetDecimals,
                      logo: matchingAsset.logo || unknownLogo,
                      // Important: Use the token amount with the correct decimals
                      amount: tokenAmount === "Unknown" ? 0 : tokenAmount,
                      price: matchingAsset.price || 0
                    };
                    console.log("Created tokenInfo with correct decimals:", tokenInfo);
                  } else {
                    console.error("No matching asset found for address:", normalizedTokenAddress);
                  }
                }
              } catch (parseError) {
                console.error("Error parsing storedAssetsJson:", parseError, "Raw value:", storedAssetsJson);
              }
            }
          } catch (error) {
            console.error("Error reading stored assets:", error);
          }
          
          // If we couldn't find token info in assets, use basic info
          if (!tokenInfo) {
            console.log("Using basic token info with amount:", tokenAmount);
            tokenInfo = {
              address: tokenAddress,
              name: "Unknown Token",
              symbol: "TOKEN",
              decimals: 18,
              logo: unknownLogo,
              amount: tokenAmount === "Unknown" ? 0 : tokenAmount,
              price: 0
            };
            console.log("Created tokenInfo:", tokenInfo);
          }
          
          // Try to use more accurate token info from account's token list
          try {
            const currentAccount = AccountStorage.getCurrentAccount();
            if (currentAccount && currentAccount.tokens) {
              // Find token matches in account
              const normalizedTokenAddress = tokenAddress.toLowerCase();
              
              // Look for previous transactions with this token for details
              const existingTokens = currentAccount.transactions
                .filter((tx: Transaction) => tx.token && 
                        tx.token.address && 
                        tx.token.address.toLowerCase() === normalizedTokenAddress &&
                        tx.token.name !== "Unknown Token")
                .map((tx: Transaction) => tx.token);
                
              if (existingTokens.length > 0) {
                const existingToken = existingTokens[0];
                if (existingToken && tokenInfo) {
                  tokenInfo = {
                    ...tokenInfo,
                    name: existingToken.name || tokenInfo.name,
                    symbol: existingToken.symbol || tokenInfo.symbol,
                    decimals: existingToken.decimals || tokenInfo.decimals,
                    logo: existingToken.logo || tokenInfo.logo,
                  };
                }
              }
            }
          } catch (error) {
            console.error("Error retrieving token information:", error);
          }
          
          
         
          
          if (tokenAmount === "Unknown") {
            console.log("Token amount is Unknown, setting to 0 with hasUnknownAmount flag");
            tokenInfo.amount = 0;
            TransactionService.addTokenTransaction(
              tokenAction as TokenAction,
              tokenInfo,
              "pending",
              txParams.from || "",
              recipient,
              undefined,
              true // flag to indicate unknown amount
            );
          } else {
            console.log("Token amount is known:", tokenAmount, "type:", typeof tokenAmount);
            
            // IMPORTANT: Check for any hardcoded values (THIS IS LIKELY THE ROOT CAUSE)
            // Some code might be setting default values of 0.1 for TEST tokens
            // Make sure we're using the actual extracted amount
            if (typeof tokenAmount === 'number' && !isNaN(tokenAmount)) {
              console.log("Using actual extracted amount:", tokenAmount);
              tokenInfo.amount = tokenAmount;
            } else {
              console.log("Invalid token amount, marking as unknown");
              tokenInfo.amount = 0;
              tokenInfo.hasUnknownAmount = true;
            }
            
            console.log("Final token info being added to transaction:", tokenInfo);
            TransactionService.addTokenTransaction(
              tokenAction as TokenAction,
              tokenInfo,
              "pending",
              txParams.from || "",
              recipient,
              undefined,
            );
          }
        } else {
          // Use addNonTokenTransaction for regular transactions
          const tx = {
            action: "" as const,
            token: null,
            timestamp: Date.now(),
            status: "pending" as const,
            txHash: typeof txParams.from === 'string' ? txParams.from : "",
            description: "Transaction from external app (Pending)"
          };
          TransactionService.addNonTokenTransaction(tx);
        }
      }
    } catch (error) {
      console.error("Error handling RPC request:", error)
    }
  }
  
  /**
   * Sets up polling to check if a transaction has completed
   * This is necessary because sometimes transactions complete but aren't properly removed from the queue
   */
  private setupTransactionCompletionPolling(txId: string, requestId: string) {
    console.log(`Setting up transaction completion polling for ${txId}`);
    
    // Check every 10 seconds for up to 2 minutes
    const pollInterval = 10000; // 10 seconds
    const maxPolls = 12; // 2 minutes total
    let pollCount = 0;
    
    const checkTransaction = () => {
      pollCount++;
      console.log(`Checking transaction completion (attempt ${pollCount}/${maxPolls})`);
      
      // Check if the txId record still exists
      const txDataJson = window.localStorage.getItem(`obsidion_tx_${txId}`);
      if (!txDataJson) {
        console.log(`Transaction ${txId} record no longer exists, stopping polling`);
        return; // Record was deleted, no need to continue polling
      }
      
      try {
        const txData = JSON.parse(txDataJson);
        
        // If it's already marked as completed, stop polling
        if (txData.completed) {
          console.log(`Transaction ${txId} already marked as completed`);
          return;
        }
        
        // Check if the transaction is still in the queue
        const isInQueue = this.queue.some(item => item.requestId === requestId);
        if (!isInQueue) {
          console.log(`Transaction ${requestId} no longer in queue, marking as completed`);
          
          // Mark as completed to prevent duplicate processing
          txData.completed = true;
          window.localStorage.setItem(`obsidion_tx_${txId}`, JSON.stringify(txData));
          
          // Force transaction service to check statuses
          TransactionService.checkTransactionStatuses();
          return;
        }
        
        // Check if we've been polling for too long
        if (pollCount >= maxPolls) {
          console.log(`Max polls reached for transaction ${txId}, stopping polling`);
          return;
        }
        
        // Continue polling if we haven't completed yet
        setTimeout(checkTransaction, pollInterval);
        
      } catch (error) {
        console.error(`Error checking transaction ${txId}:`, error);
        // Continue polling despite the error
        if (pollCount < maxPolls) {
          setTimeout(checkTransaction, pollInterval);
        }
      }
    };
    
    // Start polling
    setTimeout(checkTransaction, pollInterval);
  }

  // Add a method to check for duplicate requests in the queue
  private isDuplicateRequest(requestId: string): boolean {
    // First check if we already have this exact requestId
    const hasSameRequestId = this.queue.some((item) => item.requestId === requestId)

    if (hasSameRequestId) {
      console.log(`Request with ID ${requestId} is already in queue`)
      return true
    }

    return false
  }

  async executeMethod(
    method: string,
    requestParam: unknown,
    extraParams: ExtraParams,
  ): Promise<unknown> {
    console.log("executeMethod...", method, requestParam, extraParams)

    if (method !== "aztec_call" && this.uiManager) {
      extraParams = {
        ...extraParams,
        uiManager: this.uiManager,
      }
    }

    // Add the transactionQueueService to extraParams for sendTransaction method
    if (method === "aztec_sendTransaction") {
      console.log("Adding transaction queue service to sendTransaction params");
      extraParams = {
        ...extraParams,
        transactionQueueService: this.transactionQueueService,
      }
    }

    const methodFunction = this.methodsMap[method as MethodKey]
    if (methodFunction) {
      try {
        console.log(`Executing method ${method}...`);
        const result = await methodFunction(requestParam, extraParams);
        console.log(`Method ${method} execution completed with result:`, result);
        
        // If this was a transaction, mark any pending records as completed
        if (method === "aztec_sendTransaction" && result) {
          console.log("Transaction executed successfully, updating records");
          
          // Find any localStorage records for pending transactions
          for (const key of Object.keys(window.localStorage)) {
            if (key.startsWith('obsidion_tx_')) {
              try {
                const txData = JSON.parse(window.localStorage.getItem(key) || '{}');
                const params = requestParam as TransactionParams;
                
                // If this tx matches the from address, update it to success
                if (params.from && txData.params && txData.params.from === params.from) {
                  console.log(`Found pending tx record: ${key}, updating status`);
                  txData.status = "success";
                  window.localStorage.setItem(key, JSON.stringify(txData));
                  
                  // Force transaction service to refresh
                  TransactionService.checkTransactionStatuses();
                }
              } catch (error) {
                console.error(`Error updating tx data for ${key}:`, error);
              }
            }
          }
        }
        
        return result;
      } catch (error: Error | unknown) {
        console.error(`Error executing method ${method}:`, error);
        
        // Mark transaction as failed if there was an error
        if (method === "aztec_sendTransaction") {
          console.error("Transaction failed, updating records");
          
          // Find transaction records and mark them as failed
          for (const key of Object.keys(window.localStorage)) {
            if (key.startsWith('obsidion_tx_')) {
              try {
                const txData = JSON.parse(window.localStorage.getItem(key) || '{}');
                const params = requestParam as TransactionParams;
                
                // If this tx matches the from address, update it to failed
                if (params.from && txData.params && txData.params.from === params.from) {
                  console.log(`Marking tx record as failed: ${key}`);
                  txData.status = "failed";
                  txData.error = error instanceof Error ? error.message : "Transaction failed";
                  window.localStorage.setItem(key, JSON.stringify(txData));
                  
                  // Force transaction service to refresh
                  TransactionService.checkTransactionStatuses();
                }
              } catch (parseError) {
                console.error(`Error updating tx data for ${key}:`, parseError);
              }
            }
          }
        }
        
        throw error;
      }
    } else {
      throw new Error(`Unsupported method: ${method}`)
    }
  }

  methodsMap = {
    aztec_requestAccounts: (requestParam: unknown, extraParams: ExtraParams) =>
      requestAccounts(extraParams as ExtraRequestAccountsParams),
    aztec_sendTransaction: (requestParam: unknown, extraParams: ExtraParams) =>
      sendTransaction(requestParam as any, extraParams as ExtraSendTransactionParams),
    aztec_call: (requestParam: unknown, extraParams: ExtraParams) =>
      simulateTransaction(requestParam as any, extraParams as ExtraSimulateTxParams),
    wallet_watchAssets: (requestParam: unknown, extraParams: ExtraParams) =>
      addToken(
        requestParam as Parameters<RpcRequestMap["wallet_watchAssets"]>,
        extraParams as ExtraAddTokenParams,
      ),
  }

  get supportedMethods() {
    return Object.keys(this.methodsMap)
  }

  get supportedEvents() {
    return Object.keys(this.eventsMap)
  }

  public removeFromQueue(requestId: string) {
    const queueItem = this.queue.find(item => item.requestId === requestId)
    if (queueItem) {
      // Check if this was a send transaction request
      if (queueItem.rpcRequest.method === 'aztec_sendTransaction') {
        console.log(`Processing completed transaction for requestId: ${requestId}`)
        
        // Get transaction params safely with proper typing
        const params = queueItem.rpcRequest.params as unknown[];
        const txParams = params && params.length > 0 ? params[0] as TransactionParams : {};
        
        // Update transaction status and check for completed transactions
        if (this.transactionQueueService) {
          // Find any pending queue items
          const queueItems = this.transactionQueueService.getQueue()
            .filter(item => item.status === 'pending')
          
          if (queueItems.length > 0) {
            const queueItemId = queueItems[0].id
            console.log(`Updating transaction status to success for ${queueItemId}`)
            
            // Update the queue item status
            this.transactionQueueService.updateStatus(queueItemId, "success", 100);
          }
          
          // Force a check of all transaction statuses
          TransactionService.checkTransactionStatuses();
        }
      }
    }
    
    this.queue = this.queue.filter((x) => x.requestId !== requestId)
    this.emit("queueUpdated", this.queue)
  }

  // Clean up event listeners when the wallet is destroyed
  public destroy() {
    this.queue = []
    this.removeAllListeners() // Remove all event listeners
  }

  eventSubscribers = new Set<OnEventCallback>()

  onEvent(cb: OnEventCallback) {
    this.eventSubscribers.add(cb)
    return () => {
      this.eventSubscribers.delete(cb)
    }
  }

  eventsMap = {
    accountsChanged: (address: string) => {
      return {
        name: "accountsChanged",
        data: [address],
      }
    },
  } satisfies {
    [K in keyof RpcEventsMap]: (...args: RpcEventsMap[K]) => {
      name: K
      data: RpcEventsMap[K]
    }
  }
}
export interface RpcQueueRequest {
  readonly requestId: string
  readonly rpcRequest: RpcRequest
  readonly promise: ReturnType<typeof promiseWithResolvers<RpcResponse>>
}

export function promiseWithResolvers<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
} {
  const ret = {
    promise: undefined as unknown as Promise<T>,
    resolve: undefined as unknown as (value: T) => void,
    reject: undefined as unknown as (reason: unknown) => void
  }
  ret.promise = new Promise((resolve, reject) => {
    ret.resolve = resolve
    ret.reject = reject
  })
  return ret
}

type OnEventCallback = <K extends keyof RpcEventsMap = keyof RpcEventsMap>(event: {
  name: K
  data: RpcEventsMap[K]
}) => void

export type RpcRequest = Readonly<{
  id: unknown
  method: string
  params: unknown[]
}>

export type RpcResponse = ReturnType<typeof rpcResult> | ReturnType<typeof rpcError>

export function rpcError(
  request: {
    id: unknown
  },
  error: { code: number; message: string },
) {
  return {
    id: request.id,
    jsonrpc: "2.0",
    error,
  }
}

export function rpcResult<T>(
  request: {
    id: unknown
  },
  result: T,
) {
  return {
    id: request.id,
    jsonrpc: "2.0",
    result,
  }
}
