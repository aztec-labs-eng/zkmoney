import { EventEmitter } from "events" // Import EventEmitter
import { requestAccounts, sendTransaction } from "./methods"
import { ExtraParams, RequestAccountsParams, RpcRequestMap } from "./types"
import { simulateTransaction } from "./methods/simulateTransaction"

const LOCAL_STORAGE_KEY = "obsidion_rpc_queue"
export class RpcService extends EventEmitter {
  // Extend EventEmitter
  queue: RpcQueueRequest[] = []

  constructor() {
    super() // Call the parent class constructor

    // Load queue from localStorage
    this.loadQueueFromLocalStorage()

    console.log("Initializing RpcService...")
    window.addEventListener("message", this.onMessage)
    console.log("event listener onMessage set up")
  }

  /**
   * Loads the queue from localStorage.
   * Since MessageEventSource cannot be serialized, it needs to be handled appropriately.
   */
  private loadQueueFromLocalStorage() {
    try {
      const storedQueue = localStorage.getItem(LOCAL_STORAGE_KEY)
      if (storedQueue) {
        const parsedQueue: Partial<RpcQueueRequest>[] = JSON.parse(storedQueue)
        this.queue = parsedQueue.map((item) => ({
          requestId: item.requestId!,
          id: item.id!,
          requesterId: item.requesterId!,
          rpcRequest: item.rpcRequest!,
          // Since `source` cannot be restored, it is set to null or handled as needed
          source: null as unknown as MessageEventSource,
          promise: promiseWithResolvers<RpcResponse>(),
        }))
        console.log("Queue loaded from localStorage.")
        this.emit("queueUpdated", this.queue)
      }
    } catch (error) {
      console.error("Failed to load queue from localStorage:", error)
    }
  }

  /*
   * Saves the current queue to localStorage.
   * Only serializable parts of RpcQueueRequest are stored.
   */
  private saveQueueToLocalStorage() {
    try {
      const serializableQueue = this.queue.map(({ requestId, id, requesterId, rpcRequest }) => ({
        requestId,
        id,
        requesterId,
        rpcRequest,
      }))
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(serializableQueue))
      console.log("Queue saved to localStorage.")
    } catch (error) {
      console.error("Failed to save queue to localStorage:", error)
    }
  }

  async executeMethod(
    method: string,
    requestParam: unknown,
    extraParams: ExtraParams,
  ): Promise<any> {
    switch (method) {
      case "aztec_requestAccounts":
        return await requestAccounts(extraParams as RequestAccountsParams)
      case "aztec_sendTransaction":
        return await sendTransaction(
          requestParam as Parameters<RpcRequestMap["aztec_sendTransaction"]>,
          extraParams,
        )
      case "aztec_call":
        return await simulateTransaction(
          requestParam as Parameters<RpcRequestMap["aztec_call"]>,
          extraParams,
        )
      default:
        throw new Error(`Unsupported method: ${method}`)
    }
  }

  //private onMessage = async (event: MessageEvent<MessageEventData>) => {
  private onMessage = async (event: any) => {
    console.log("event: ", event)

    // Not from the same origin
    if (event.origin === window.location.origin) {
      console.warn("same origin")
      return
    }

    // Should source exist
    if (!event.source) {
      console.warn("no event source", event)
      return
    }

    // Check if it's a configuration event
    if (event.data.event === "PopupLoadedRequest") {
      console.log("PopupLoadedRequest...")
      this.postMessage(
        {
          event: "PopupLoaded",
          requestId: event.data.requestId,
        },
        event.origin,
        event.source,
      )
      return
    }

    // Check if it's a configuration event
    if (event.data.event === "IFrameLoadedRequest") {
      console.log("IFrameLoadedRequest...")
      this.postMessage(
        {
          event: "IFrameLoaded",
          requestId: event.data.requestId,
        },
        event.origin,
        event.source,
      )
      return
    }

    const rpcRequest = event.data?.data
    if (!rpcRequest || rpcRequest?.jsonrpc !== "2.0") {
      console.warn("invalid rpcRequest", rpcRequest)
      return
    }

    // event.data.data.id = event.data.requestId;

    await this.addRequest(event.data.requestId, event.origin, event.data?.data, event.source)
  }

  async addRequest(
    requestId: string,
    requesterId: string,
    req: RpcRequest,
    source: MessageEventSource,
  ) {
    console.log("addRequest...")

    const item: RpcQueueRequest = {
      requestId,
      id: `${requesterId}-${req.id}`,
      requesterId,
      source,
      rpcRequest: req,
      promise: promiseWithResolvers(),
    }

    console.log("item: ", item)

    // deduplicate
    if (this.findRequest(item.id)) {
      console.log("deduplicate request", item)
      const existingRequest = this.findRequest(item.id)
      if (existingRequest) {
        return await existingRequest.promise.promise
      }
    }

    this.queue.push(item)
    console.log("queue.length:", this.queue.length)
    this.emit("queueUpdated", this.queue) // Emit event after adding to queue

    this.saveQueueToLocalStorage()

    return item.promise.promise
  }

  private findRequest(id: string) {
    return this.queue.find((x) => x.id === id)
  }

  public removeFromQueue(id: string) {
    this.queue = this.queue.filter((x) => x.id !== id)
    this.emit("queueUpdated", this.queue) // Emit event after removing from queue

    this.saveQueueToLocalStorage()
  }

  // public async postMessage(
  public postMessage(message: unknown, targetOrigin: string, targetWindow: MessageEventSource) {
    console.log("Sending message to DApp:", {
      message,
      targetOrigin,
      targetWindow,
    })

    try {
      if (targetWindow && "postMessage" in targetWindow) {
        console.log("postMessage in targetWindow")
        ;(targetWindow as Window).postMessage(message, {
          targetOrigin,
        })
      } else {
        console.error("Invalid target window:", targetWindow)
      }
    } catch (error) {
      console.error("Failed to post message:", error)
    }
  }

  // Clean up event listeners when the wallet is destroyed
  public destroy() {
    window.removeEventListener("message", this.onMessage)
    this.removeAllListeners() // Remove all event listeners
  }
}

export interface RpcQueueRequest {
  readonly requestId: string
  readonly id: string
  readonly requesterId: string
  readonly rpcRequest: RpcRequest
  readonly source: MessageEventSource // test
  readonly promise: ReturnType<typeof promiseWithResolvers<RpcResponse>>
}

export function promiseWithResolvers<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
} {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ret: any = {}
  ret.promise = new Promise((resolve, reject) => {
    ret.resolve = resolve
    ret.reject = reject
  })
  return ret
}

type RpcRequest = Readonly<{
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
