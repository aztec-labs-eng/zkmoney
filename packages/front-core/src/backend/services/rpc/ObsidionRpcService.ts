import { EventEmitter } from "eventemitter3" // Import EventEmitter
// import { RpcRequestMap, RpcEventsMap } from "@nemi-fi/wallet-sdk/internal"
// import { RpcRequestMap, RpcEventsMap } from "./sdk-mock"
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

type MethodKey = keyof typeof ObsidionRpcService.prototype.methodsMap

export class ObsidionRpcService extends EventEmitter {
  // Extend EventEmitter
  queue: RpcQueueRequest[] = []
  // Map to track which connection each request came from
  private requestConnectionMap = new Map<string, string>()
  // Add timestamp tracking for request timeout
  private requestTimestamps = new Map<string, number>()
  // Cleanup timer
  private cleanupTimer?: NodeJS.Timeout

  constructor(private uiManager?: UIManager) {
    super() // Call the parent class constructor
    // Start periodic cleanup of stale requests
    this.startCleanupTimer()
  }

  private startCleanupTimer() {
    this.cleanupTimer = setInterval(() => {
      this.cleanupStaleRequests()
    }, 30000) // Check every 30 seconds
  }

  private cleanupStaleRequests() {
    const now = Date.now()
    const maxAge = 10 * 60 * 1000 // 10 minutes

    const staleRequestIds = Array.from(this.requestTimestamps.entries())
      .filter(([_, timestamp]) => now - timestamp > maxAge)
      .map(([requestId]) => requestId)

    staleRequestIds.forEach((requestId) => {
      console.log(`Cleaning up stale request: ${requestId}`)
      this.removeFromQueue(requestId)
    })
  }

  public async handleRpcRequest(request: RpcRequest, topic: string, connectionString: string) {
    console.log(
      `Handling RPC request on topic ${topic} for connection ${connectionString}:`,
      request,
    )

    try {
      // Create a queue item for this request
      const requestId = `${topic}-${request.id}`
      console.log("requestId: ", requestId)

      // Store the connection mapping for this request
      this.requestConnectionMap.set(requestId, connectionString)
      // Store timestamp for cleanup
      this.requestTimestamps.set(requestId, Date.now())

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

      // The WalletPopup component will handle the request from the queue
    } catch (error) {
      console.error("Error handling RPC request:", error)
    }
  }

  /**
   * Get the connection string for a given request ID
   * @param requestId The request ID
   * @returns The connection string or undefined if not found
   */
  public getConnectionForRequest(requestId: string): string | undefined {
    return this.requestConnectionMap.get(requestId)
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
  ): Promise<any> {
    console.log("executeMethod...", method, requestParam, extraParams)

    if (method !== "aztec_call" && this.uiManager) {
      extraParams = {
        ...extraParams,
        uiManager: this.uiManager,
      }
    }

    const methodFunction = this.methodsMap[method as MethodKey]
    if (methodFunction) {
      return await methodFunction(requestParam, extraParams)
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
        // requestParam as Parameters<RpcRequestMap["wallet_watchAssets"]>,
        requestParam as any,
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
    this.queue = this.queue.filter((x) => x.requestId !== requestId)
    // Clean up the connection mapping when removing from queue
    this.requestConnectionMap.delete(requestId)
    this.requestTimestamps.delete(requestId)
    this.emit("queueUpdated", this.queue)
  }

  // Clean up event listeners when the wallet is destroyed
  public destroy() {
    this.queue = []
    this.requestConnectionMap.clear()
    this.requestTimestamps.clear()
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer)
    }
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
    // [K in keyof RpcEventsMap]: (...args: RpcEventsMap[K]) => {
    //   name: K
    //   data: RpcEventsMap[K]
    // }
  }

  /**
   * Validate if a connection is still active
   * @param connectionString The connection string to validate
   * @returns boolean indicating if connection is active
   */
  public validateConnection(connectionString: string): boolean {
    // This method should be called with a bridge checker function
    // For now, we'll return true and let the caller handle the validation
    return true
  }

  /**
   * Clean up requests for a specific connection when it's disconnected
   * @param connectionString The connection string that was disconnected
   */
  public cleanupConnectionRequests(connectionString: string) {
    const requestsToRemove = Array.from(this.requestConnectionMap.entries())
      .filter(([_, connStr]) => connStr === connectionString)
      .map(([requestId]) => requestId)

    requestsToRemove.forEach((requestId) => {
      console.log(`Cleaning up request for disconnected connection: ${requestId}`)
      this.removeFromQueue(requestId)
    })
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
  const ret: any = {}
  ret.promise = new Promise((resolve, reject) => {
    ret.resolve = resolve
    ret.reject = reject
  })
  return ret
}

// type OnEventCallback = <K extends keyof RpcEventsMap = keyof RpcEventsMap>(event: {
//   name: K
//   data: RpcEventsMap[K]
// }) => void
type OnEventCallback = <K extends keyof any = keyof any>(event: { name: K; data: any[K] }) => void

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
