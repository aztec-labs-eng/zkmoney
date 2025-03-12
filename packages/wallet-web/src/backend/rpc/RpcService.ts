import { EventEmitter } from "events" // Import EventEmitter
import { requestAccounts, sendTransaction, simulateTransaction, addToken } from "./methods"
import {
  ExtraAddTokenParams,
  ExtraParams,
  ExtraRequestAccountsParams,
  ExtraSendTransactionParams,
  ExtraSimulateTxParams,
} from "./types"
import { RpcRequestMap, RpcEventsMap } from "@shieldswap/wallet-sdk/internal"
import { UIManager } from "./popupUIManager"

type MethodKey = keyof typeof RpcService.prototype.methodsMap

export class RpcService extends EventEmitter {
  // Extend EventEmitter
  queue: RpcQueueRequest[] = []

  constructor(private uiManager?: UIManager) {
    super() // Call the parent class constructor

    console.log("Initializing RpcService...")
    window.addEventListener("message", this.onMessage)
    console.log("event listener onMessage set up")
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
      sendTransaction(
        requestParam as Parameters<RpcRequestMap["aztec_sendTransaction"]>,
        extraParams as ExtraSendTransactionParams,
      ),
    aztec_call: (requestParam: unknown, extraParams: ExtraParams) =>
      simulateTransaction(
        requestParam as Parameters<RpcRequestMap["aztec_call"]>,
        extraParams as ExtraSimulateTxParams,
      ),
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

  //private onMessage = async (event: MessageEvent<MessageEventData>) => {
  private onMessage = async (event: any) => {
    console.log("event: ", event)

    // Not from the same origin
    if (event.origin === window.location.origin) {
      console.warn("same origin")
      return
    }

    // Should source exist
    // if (!event.source) {
    //   console.warn("no event source", event)
    //   return
    // }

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

    if (event.origin === "https://accounts.google.com") {
      console.log("ignore google accounts event...")
      return
    }

    // event.data.data.id = event.data.requestId;
    if (this.isPopupRequest(event.data.requestId, event.source)) {
      console.log("isPopupRequest...")
      await this.addRequest(event.data.requestId, event.origin, event.data?.data, event.source)
    }
  }

  public isPopupRequest(
    requestId: string | undefined | null,
    source: MessageEventSource | undefined | null,
  ) {
    console.log("isPopupRequest...", requestId, source)
    return requestId && source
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

    return item.promise.promise
  }

  private findRequest(id: string) {
    return this.queue.find((x) => x.id === id)
  }

  public removeFromQueue(id: string) {
    this.queue = this.queue.filter((x) => x.id !== id)
    this.emit("queueUpdated", this.queue) // Emit event after removing from queue
  }

  // public async postMessage(
  public postMessage(message: unknown, targetOrigin: string, targetWindow: MessageEventSource) {
    console.log("Sending message to DApp:", {
      message,
      targetOrigin,
      targetWindow,
    })

    try {
      if ("postMessage" in targetWindow) {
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

type OnEventCallback = <K extends keyof RpcEventsMap = keyof RpcEventsMap>(event: {
  name: K
  data: RpcEventsMap[K]
}) => void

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
