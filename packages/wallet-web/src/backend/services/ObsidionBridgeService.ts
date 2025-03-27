import { EventEmitter } from "events"
import { requestAccounts, sendTransaction, simulateTransaction, addToken } from "../rpc/methods"
import {
  ExtraAddTokenParams,
  ExtraParams,
  ExtraRequestAccountsParams,
  ExtraSendTransactionParams,
  ExtraSimulateTxParams,
} from "../rpc/types"
import { RpcRequestMap, RpcEventsMap, request } from "@shieldswap/wallet-sdk/internal"
import { UIManager } from "../rpc/popupUIManager"
import { BridgeSubscriber, generateECDHKeyPair, KeyPair } from "@obsidion/bridge"
import debug from "debug"

const log = debug("wallet:rpc-service")

type MethodKey = keyof typeof ObsidionBridgeService.prototype.methodsMap

export class ObsidionBridgeService extends EventEmitter {
  queue: RpcQueueRequest[] = []
  private bridgeSubscriber: BridgeSubscriber
  private activeConnections: Map<
    string,
    {
      connectionUrl: string
      isSecureChannelEstablished: boolean
      ready: boolean
      sendSecureMessage: (method: string, params?: any) => Promise<boolean>
    }
  > = new Map()

  constructor(private isPopup: boolean, private uiManager?: UIManager) {
    super()
    log("Initializing ObsidionBridgeService...")
    this.bridgeSubscriber = new BridgeSubscriber()

    // Load active connections from localStorage
    this.loadActiveConnectionsFromStorage()

    // Allow apps to discover the wallet
    this.setupBridgeDiscovery()
  }

  // New method to save connections to localStorage
  private saveActiveConnectionsToStorage() {
    if (typeof localStorage === "undefined") return

    // Convert Map to array of entries for serialization
    const connectionEntries = Array.from(this.activeConnections.entries()).map(
      ([topic, connection]) => {
        // We can't serialize the sendSecureMessage function, so we omit it
        return [
          topic,
          {
            connectionUrl: connection.connectionUrl,
            isSecureChannelEstablished: connection.isSecureChannelEstablished,
            ready: connection.ready,
            // sendSecureMessage will be recreated when we reconnect
          },
        ]
      },
    )

    try {
      localStorage.setItem("obsidion-active-connections", JSON.stringify(connectionEntries))
      log("Saved active connections to localStorage")
    } catch (error) {
      log("Error saving active connections to localStorage:", error)
    }
  }

  // New method to load connections from localStorage
  private loadActiveConnectionsFromStorage() {
    if (typeof localStorage === "undefined") return

    try {
      const storedConnections = localStorage.getItem("obsidion-active-connections")
      if (!storedConnections) return

      const connectionEntries = JSON.parse(storedConnections)

      // Restore stored connections, but don't set sendSecureMessage yet
      // We'll reconnect to each one
      for (const [topic, connection] of connectionEntries) {
        log(`Found stored connection for topic ${topic}`)

        // Reconnect to the bridge to restore the connection
        this.connectToBridge(connection.connectionUrl).catch((error) => {
          log(`Error reconnecting to stored connection: ${error}`)
        })
      }
    } catch (error) {
      log("Error loading active connections from localStorage:", error)
    }
  }

  public getConnectionUrl(topic: string) {
    return this.activeConnections.get(topic)?.connectionUrl
  }

  public setupBridgeDiscovery() {
    console.log("setupBridgeDiscovery...")
    try {
      // Check if we have a connection URL in the current page URL
      if (typeof window !== "undefined") {
        if (this.isPopup) {
          const connectionInfo = parseConnectionUrl()
          if (connectionInfo && connectionInfo.bridgeUrl) {
            console.log("connectionInfo: ", connectionInfo)
            log(`Found connection URL in page params: ${connectionInfo.connectionUrl}`)
            // Connect to the bridge automatically with a slight delay to ensure DOM is ready
            setTimeout(() => {
              this.connectToBridge(connectionInfo.connectionUrl)
            }, 100)
          }
        } else {
          const connectionUrl = localStorage.getItem("obsidion-connection-url")
          if (connectionUrl) {
            this.connectToBridge(connectionUrl)
          }
        }
      }

      // Also listen for manual connection events from the application
      document.addEventListener("obsidion:connect", (e: any) => {
        if (e.detail && e.detail.connectionUrl) {
          log(`Connection requested to bridge: ${e.detail.connectionUrl}`)
          this.connectToBridge(e.detail.connectionUrl)
        }
      })
    } catch (error) {
      log("Error in setupBridgeDiscovery:", error)
    }
  }

  async connectToBridge(connectionUrl: string): Promise<boolean> {
    console.log("connectToBridge: ", connectionUrl)
    try {
      log(`Connecting to bridge: ${connectionUrl}`)
      // Check if already connected to this bridge
      // for (const [topic, connection] of this.activeConnections.entries()) {
      //   console.log("topic, connection: ", topic, connection)
      //   if (connection.connectionUrl === connectionUrl) {
      //     log(`Already connected to bridge: ${connectionUrl} on topic ${topic}`)
      //     return true
      //   }
      // }

      const keyPair: KeyPair = localStorage.getItem("obsidion-key-pair")
        ? {
            privateKey: new Uint8Array(
              JSON.parse(localStorage.getItem("obsidion-key-pair") as string).privateKey,
            ),
            publicKey: new Uint8Array(
              JSON.parse(localStorage.getItem("obsidion-key-pair") as string).publicKey,
            ),
          }
        : await generateECDHKeyPair()

      console.log("connecting... keyPair: ", keyPair)

      const connection = await this.bridgeSubscriber.connect(connectionUrl, { keyPair })
      console.log("connected... connection: ", connection)

      localStorage.setItem(
        "obsidion-key-pair",
        JSON.stringify({
          privateKey: Array.from(keyPair.privateKey),
          publicKey: Array.from(keyPair.publicKey),
        }),
      )
      const topic = connection.topic

      console.log("topic: ", topic)
      log(`Connected to bridge on topic: ${topic}`)

      // Store connection with initial state
      this.activeConnections.set(topic, {
        connectionUrl,
        isSecureChannelEstablished: false,
        ready: false,
        sendSecureMessage: connection.sendSecureMessage,
      })

      // Save the updated connections to localStorage
      this.saveActiveConnectionsToStorage()

      // Set up event listeners
      connection.onBridgeConnect((connectedTopic) => {
        log(`Bridge connected on topic: ${connectedTopic}`)
        console.log("Bridge connected on topic: ", connectedTopic)
      })

      // Key for secure channel establishment
      connection.onSecureChannelEstablished(async () => {
        log(`Secure channel established on topic: ${topic}`)

        const existingConnection = this.activeConnections.get(topic)
        if (existingConnection) {
          existingConnection.isSecureChannelEstablished = true
          // Save the updated state to localStorage
          this.saveActiveConnectionsToStorage()
        }
      })

      connection.onMessageReceived(async (message) => {
        log(`Received message on topic ${topic}:`, message)
        console.log("message: ", message)

        // Handle hello message - this is part of initial connection
        if (this.isPopup && message.method === "hello") {
          console.log("Received hello message on topic: ", topic)
          const existingConnection = this.activeConnections.get(topic)
          if (existingConnection) {
            existingConnection.ready = true
            // Save the updated state to localStorage
            this.saveActiveConnectionsToStorage()
          }
          return
        }

        // if (!this.activeConnections.get(topic)?.ready) {
        //   console.warn("Received message before ready:", message)
        //   return
        // }

        console.log("Received message on topic: ", topic)

        // Handle WALLET_RPC message - this is the actual RPC request
        if (message.method === "WALLET_RPC" && message.params) {
          console.log("Received WALLET_RPC:", message.params)

          if (this.isPopup) {
            if (message.params.method === "aztec_call") {
              this.sendResponseToHost(topic, message.params.id, {
                error: {
                  code: -32000,
                  message: "aztec_call is not supported in popup mode",
                },
              })
              return
            }
          } else {
            if (message.params.method !== "aztec_call") {
              this.sendResponseToHost(topic, message.params.id, {
                error: {
                  code: -32000,
                  message: "requested method is not supported in non popup mode",
                },
              })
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

          console.log("rpcRequest:", rpcRequest)

          // Process the RPC request (removed timeout)
          await this.handleRpcRequest(topic, rpcRequest)
          return
        }
      })

      connection.onError((error) => {
        log(`Error on topic ${topic}:`, error)
        this.emit("error", { topic, error })
      })

      return true
    } catch (error) {
      log("Failed to connect to bridge:", error)
      return false
    }
  }

  public async sendResponseToHost(topic: string, requestId: string, result: any): Promise<boolean> {
    const connection = this.activeConnections.get(topic)
    if (!connection || !connection.isSecureChannelEstablished) {
      console.error(`Cannot sed response: connection not ready for topic ${topic}`)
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

    try {
      return await connection.sendSecureMessage(message.method, message.params)
    } catch (error) {
      console.error("Error sending response:", error)
      return false
    }
  }

  private async handleRpcRequest(topic: string, request: RpcRequest) {
    console.log(`Handling RPC request on topic ${topic}:`, request)

    const connection = this.activeConnections.get(topic)
    if (!connection) {
      console.error(`No connection found for topic ${topic}`)
      return
    }

    if (!connection.isSecureChannelEstablished) {
      console.error(`Secure channel not established for topic ${topic}`)
      return
    }

    try {
      // Create a queue item for this request
      const requestId = `${topic}-${request.id}`
      console.log("requestId: ", requestId)
      //   const id = request.id as string
      const { promise, resolve, reject } = promiseWithResolvers<RpcResponse>()

      const queueItem: RpcQueueRequest = {
        requestId,
        topic,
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

  async executeMethod(
    method: string,
    requestParam: unknown,
    extraParams: ExtraParams,
  ): Promise<any> {
    log("executeMethod...", method, requestParam, extraParams)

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
    this.bridgeSubscriber.closeAll()
    this.removeAllListeners()
    localStorage.removeItem("obsidion-key-pair")
    localStorage.removeItem("obsidion-connection-url")
    document.removeEventListener("obsidion:connect", this.setupBridgeDiscovery)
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
function parseConnectionUrl() {
  // Get the current URL of the page
  const currentUrl = window.location.href

  // Parse the URL to access its components
  const url = new URL(currentUrl)

  // Extract the connectionUrl parameter
  const encodedConnectionUrl = url.searchParams.get("connectionUrl")

  if (!encodedConnectionUrl) {
    throw new Error("No connection URL provided")
  }

  // Decode the connectionUrl (already decoded by searchParams.get)
  const connectionUrl = encodedConnectionUrl

  // Parse the connection URL to access its components
  const bridgeUrl = new URL(connectionUrl)

  // Extract important parameters from the bridge URL
  const destination = bridgeUrl.searchParams.get("d") // localhost
  const topic = bridgeUrl.searchParams.get("t") // 80aa1f18c09c274f97878d080e3f7003
  const publicKey = bridgeUrl.searchParams.get("p") // 03338baa0a93f5b4cd3de561b5fd022b91fe688ce24731d8e23ad6358b41e69be5

  return {
    connectionUrl,
    bridgeUrl: bridgeUrl.origin + bridgeUrl.pathname, // https://zkpassport.id/r
    destination,
    topic,
    publicKey,
  }
}

export interface RpcQueueRequest {
  readonly requestId: string
  readonly topic: string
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
