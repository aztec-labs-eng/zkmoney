import { EventEmitter } from "events"
import { requestAccounts, sendTransaction, simulateTransaction, addToken } from "../rpc/methods"
import {
  ExtraAddTokenParams,
  ExtraParams,
  ExtraRequestAccountsParams,
  ExtraSendTransactionParams,
  ExtraSimulateTxParams,
} from "../rpc/types"
import { RpcRequestMap, RpcEventsMap } from "@shieldswap/wallet-sdk/internal"
import { UIManager } from "../rpc/popupUIManager"
import { BridgeSubscriber, generateECDHKeyPair, KeyPair } from "@obsidion/bridge"
import { bytesToHex } from "@noble/curves/abstract/utils"

type MethodKey = keyof typeof ObsidionBridgeService.prototype.methodsMap

export class ObsidionBridgeService extends EventEmitter {
  queue: RpcQueueRequest[] = []
  private bridgeSubscriber: BridgeSubscriber
  private activeConnection: {
    topic: string
    connectionUrl: string
    keyPair: KeyPair
    isSecureChannelEstablished: boolean
    ready: boolean
    sendSecureMessage: (method: string, params?: any) => Promise<boolean>
  } | null = null
  private listeningTopic: string | null = null
  private refreshed = true
  constructor(private isPopup: boolean, private uiManager?: UIManager) {
    super()
    console.log("Initializing ObsidionBridgeService...")
    this.bridgeSubscriber = new BridgeSubscriber()

    // Load active connections from localStorage
    this.loadActiveConnectionsFromStorage()

    // Allow apps to discover the wallet
    this.setupBridgeDiscovery()
  }

  // New method to save connections to localStorage
  private saveActiveConnectionToStorage() {
    if (typeof localStorage === "undefined") return
    if (!this.activeConnection) return

    try {
      // Convert Map to array of entries for serialization
      const connectionData = {
        topic: this.activeConnection.topic,
        connectionUrl: this.activeConnection.connectionUrl,
        keyPair: {
          privateKey: Array.from(this.activeConnection.keyPair.privateKey),
          publicKey: Array.from(this.activeConnection.keyPair.publicKey),
        },
        isSecureChannelEstablished: this.activeConnection.isSecureChannelEstablished,
        ready: this.activeConnection.ready,
      }

      localStorage.setItem("obsidion-active-connection", JSON.stringify(connectionData))
      console.log("Saved active connection to localStorage")
    } catch (error) {
      console.log("Error saving active connection to localStorage:", error)
    }
  }

  // New method to load connections from localStorage
  private loadActiveConnectionsFromStorage() {
    if (typeof localStorage === "undefined") return

    try {
      const storedConnection = localStorage.getItem("obsidion-active-connection")
      if (!storedConnection) return

      const connectionData = JSON.parse(storedConnection)

      // Convert the array representations back to Uint8Array for the key pair
      const keyPair = {
        privateKey: new Uint8Array(connectionData.keyPair.privateKey),
        publicKey: new Uint8Array(connectionData.keyPair.publicKey),
      }

      console.log(
        "keyPair loaded from localStorage: ",
        "privateKey: ",
        bytesToHex(keyPair.privateKey),
        "publicKey: ",
        bytesToHex(keyPair.publicKey),
      )

      console.log(`Found stored connection for topic ${connectionData.topic}`)

      this.activeConnection = {
        topic: connectionData.topic,
        connectionUrl: connectionData.connectionUrl,
        keyPair,
        isSecureChannelEstablished: false,
        ready: false,
        sendSecureMessage: () => Promise.resolve(false),
      }
    } catch (error) {
      console.log("Error loading active connection from localStorage:", error)
    }
  }

  public getConnectionUrl() {
    return this.activeConnection?.connectionUrl
  }

  public setupBridgeDiscovery() {
    console.log("setupBridgeDiscovery...")
    console.log("this.activeConnection.keyPair: ", this.activeConnection?.keyPair)
    try {
      // Check if we have a connection URL in the current page URL
      if (typeof window !== "undefined") {
        if (this.isPopup) {
          const currentUrl = window.location.href
          console.log("currentUrl: ", currentUrl)

          // Parse the URL to access its components
          const url = new URL(currentUrl)
          console.log("url: ", url)

          // Extract the connectionUrl parameter
          const encodedConnectionUrl = url.searchParams.get("connectionUrl")
          console.log("encodedConnectionUrl: ", encodedConnectionUrl)

          if (encodedConnectionUrl) {
            // Connect to the bridge automatically with a slight delay to ensure DOM is ready
            setTimeout(() => {
              this.connectToBridge(encodedConnectionUrl, true)
              this.refreshed = false
            }, 100)
          } else if (this.activeConnection?.connectionUrl) {
            this.connectToBridge(
              this.activeConnection.connectionUrl,
              false,
              false,
              this.activeConnection.keyPair,
            )
          } else {
            console.log("no connection url found")
          }
        } else if (this.activeConnection?.connectionUrl) {
          console.log("refreshed: ", this.refreshed)
          this.connectToBridge(
            this.activeConnection.connectionUrl,
            false,
            !this.refreshed,
            this.activeConnection.keyPair,
          )

          if (this.refreshed) {
            this.refreshed = false
          }
        }
      }
    } catch (error) {
      console.log("Error in setupBridgeDiscovery:", error)
    }
  }

  async connectToBridge(
    connectionUrl: string,
    newConnection: boolean = false,
    skipCreateHander: boolean = false,
    existingKeyPair?: KeyPair,
  ): Promise<boolean> {
    console.log(
      `Connecting to bridge: ${connectionUrl}`,
      newConnection,
      skipCreateHander,
      existingKeyPair,
    )
    try {
      // If we're already processing requests, avoid interrupting
      if (this.queue.length > 0) {
        console.log("queue is not empty, skipping reconnection: ", this.queue)
        return true
      }

      const keyPair: KeyPair = newConnection
        ? await generateECDHKeyPair()
        : existingKeyPair || (await generateECDHKeyPair())

      console.log(
        "connecting... keyPair: ",
        keyPair.privateKey.toString(),
        keyPair.publicKey.toString(),
      )

      const connection = await this.bridgeSubscriber.connect(connectionUrl, {
        keyPair,
        skipCreateHander,
      })
      console.log("connected... connection: ", connection)

      const topic = connection.topic

      console.log("topic: ", topic)
      console.log(`Connected to bridge on topic: ${topic}`)

      // Set the active connection
      this.activeConnection = {
        topic,
        connectionUrl,
        keyPair,
        isSecureChannelEstablished: false,
        ready: false,
        sendSecureMessage: connection.sendSecureMessage,
      }

      // Save the updated connections to localStorage
      if (newConnection) {
        this.saveActiveConnectionToStorage()
      }

      if (skipCreateHander && this.listeningTopic === topic) {
        console.log(`Already listening for events on topic ${topic}, skipping listener setup`)
        return true
      }

      this.listeningTopic = topic

      // Set up event listeners
      connection.onBridgeConnect((connectedTopic) => {
        console.log(`Bridge connected on topic: ${connectedTopic}`)
        console.log("Bridge connected on topic: ", connectedTopic)
      })

      // Key for secure channel establishment
      connection.onSecureChannelEstablished(async () => {
        console.log(`Secure channel established on topic: ${topic}`)

        if (this.activeConnection && this.activeConnection.topic === topic) {
          this.activeConnection.isSecureChannelEstablished = true
          // Save the updated state to localStorage
          this.saveActiveConnectionToStorage()
        }
      })

      console.log("starting onMessageReceived...")
      connection.onMessageReceived(async (message) => {
        console.log("message: ", message)

        // Handle hello message - this is part of initial connection
        if (message.method === "hello") return

        console.log("Received message on topic: ", topic)

        // Handle WALLET_RPC message - this is the actual RPC request
        if (message.method === "WALLET_RPC" && message.params) {
          console.log("Received WALLET_RPC:", message.params)

          if (this.isPopup) {
            if (message.params.method === "aztec_call") {
              // this.sendResponseToHost(message.params.id, {
              //   error: {
              //     code: -32000,
              //     message: "aztec_call is not supported in popup mode",
              //   },
              // })
              // return
              return
            }
          } else {
            if (message.params.method !== "aztec_call") {
              // this.sendResponseToHost(message.params.id, {
              //   error: {
              //     code: -32000,
              //     message: "requested method is not supported in non popup mode",
              //   },
              // })
              // throw new Error("requested method is not supported in non popup mode")
              return
            }
          }

          // Get the embedded RPC request
          const { id, method, params } = message.params

          if (!method) {
            console.error("Invalid WALLET_RPC format - missing method:", message)
            return
          }

          // Create properly formatted RPC request
          const rpcRequest: RpcRequest = {
            id: id || crypto.randomUUID(),
            method,
            params: params || [],
          }

          await this.handleRpcRequest(rpcRequest)
          return
        }
      })

      // connection.onError((error) => {
      //   console.log(`Error on topic ${topic}:`, error)
      //   this.emit("error", { topic, error })

      //   // If this is our active connection, mark it as not ready
      //   if (this.activeConnection && this.activeConnection.topic === topic) {
      //     this.activeConnection.ready = false
      //     this.activeConnection.isSecureChannelEstablished = false
      //     this.saveActiveConnectionToStorage()
      //   }
      // })

      // this.activeConnection.ready = true

      return true
    } catch (error) {
      console.log("Failed to connect to bridge:", error)
      return false
    }
  }

  // Add a method to check for duplicate requests in the queue
  private isDuplicateRequest(requestId: string, request: RpcRequest): boolean {
    // First check if we already have this exact requestId
    const hasSameRequestId = this.queue.some((item) => item.requestId === requestId)

    if (hasSameRequestId) {
      console.log(`Request with ID ${requestId} is already in queue`)
      return true
    }

    // Also check if we have a request with same method and parameters
    // This helps catch cases where the same request might have different IDs
    const hasSameMethodAndParams = this.queue.some(
      (item) =>
        item.rpcRequest.method === request.method &&
        JSON.stringify(item.rpcRequest.params) === JSON.stringify(request.params),
    )

    if (hasSameMethodAndParams) {
      console.log(`Request with same method and params is already in queue`)
      return true
    }

    return false
  }

  private async handleRpcRequest(request: RpcRequest) {
    console.log("handleRpcRequest: ", request)
    if (!this.activeConnection) {
      console.error("No active connection")
      return
    }

    const topic = this.activeConnection.topic
    console.log(`Handling RPC request on topic ${topic}:`, request)

    if (!this.activeConnection.isSecureChannelEstablished) {
      console.error(`Secure channel not established for topic ${topic}`)
      return
    }

    try {
      // Create a queue item for this request
      const requestId = `${topic}-${request.id}`
      console.log("requestId: ", requestId)

      // Check if this is a duplicate request
      if (this.isDuplicateRequest(requestId, request)) {
        console.log(`Ignoring duplicate request ${requestId}`)
        return
      }
      //   const id = request.id as string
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

  public async sendResponseToHost(requestId: string, result: any): Promise<boolean> {
    if (!this.activeConnection || !this.activeConnection.isSecureChannelEstablished) {
      console.error("Cannot send response: no active connection or secure channel not established")
      return false
    }

    console.log(`Sending response to app for request ${requestId}:`, result)

    const params = {
      id: requestId,
      jsonrpc: "2.0",
      result,
    } satisfies RpcResponse

    const message = {
      method: "rpc_response",
      params,
    }

    console.log("message: ", message)
    console.log("activeConnection: ", this.activeConnection)

    try {
      return await this.activeConnection.sendSecureMessage(message.method, message.params)
    } catch (error) {
      console.error("Error sending response:", error)
      return false
    }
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

    try {
      const methodFunction = this.methodsMap[method as MethodKey]
      if (methodFunction) {
        return await methodFunction(requestParam, extraParams)
      } else {
        throw new Error(`Unsupported method: ${method}`)
      }
    } catch (error) {
      console.error("Error executing method:", error)
      throw error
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
    this.queue = this.queue.filter((x) => x.requestId !== requestId)
    this.emit("queueUpdated", this.queue)
  }

  // Clean up event listeners when the wallet is destroyed
  public destroy() {
    if (this.activeConnection) {
      this.bridgeSubscriber.closeAll()
      this.activeConnection = null
    }
    this.removeAllListeners()
    localStorage.removeItem("obsidion-active-connection")
    localStorage.removeItem("obsidion-connection-url")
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

// In the wallet code where you handle the connection
function parseConnectionUrl(url: URL) {
  // Get the current URL of the page
  // const currentUrl = window.location.href

  // // Parse the URL to access its components
  // const url = new URL(currentUrl)

  // // Extract the connectionUrl parameter
  // const encodedConnectionUrl = url.searchParams.get("connectionUrl")

  // if (!encodedConnectionUrl) {
  //   return url
  // }

  // Decode the connectionUrl (already decoded by searchParams.get)
  // const connectionUrl = encodedConnectionUrl

  // Parse the connection URL to access its components
  const bridgeUrl = new URL(url)

  // Extract important parameters from the bridge URL
  const destination = bridgeUrl.searchParams.get("d") // localhost
  const topic = bridgeUrl.searchParams.get("t") // 80aa1f18c09c274f97878d080e3f7003
  const publicKey = bridgeUrl.searchParams.get("p") // 03338baa0a93f5b4cd3de561b5fd022b91fe688ce24731d8e23ad6358b41e69be5

  return {
    bridgeUrl: bridgeUrl.origin + bridgeUrl.pathname, // https://zkpassport.id/r
    destination,
    topic,
    publicKey,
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
