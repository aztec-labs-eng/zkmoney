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
import { BridgeConnectionResult } from "node_modules/@obsidion/bridge/dist/esm/types"

type MethodKey = keyof typeof ObsidionBridgeService.prototype.methodsMap

type ConnectBridgeOptions = {
  newConnection?: boolean
  skipCreateHander?: boolean
  existingKeyPair?: KeyPair
}

export class ObsidionBridgeService extends EventEmitter {
  queue: RpcQueueRequest[] = []
  private bridgeSubscriber: BridgeSubscriber
  private activeConnection: {
    topic: string
    connectionUrl: string
    keyPair: KeyPair
    isSecureChannelEstablished: boolean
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
    console.time("setupBridgeDiscovery")
    try {
      // Check if we have a connection URL in the current page URL
      if (typeof window !== "undefined") {
        if (this.isPopup) {
          const currentUrl = window.location.href
          console.log("currentUrl: ", currentUrl)

          // Parse the URL to access its components
          const url = new URL(currentUrl)

          // Extract the connectionUrl parameter
          const encodedConnectionUrl = url.searchParams.get("connectionUrl")
          console.log("encodedConnectionUrl: ", encodedConnectionUrl)

          if (encodedConnectionUrl) {
            // Connect to the bridge automatically with a slight delay to ensure DOM is ready
            setTimeout(() => {
              this.connectToBridge(encodedConnectionUrl, {
                newConnection: true,
              })
              this.refreshed = false
            }, 100)
          } else if (this.activeConnection?.connectionUrl) {
            this.connectToBridge(this.activeConnection.connectionUrl, {
              existingKeyPair: this.activeConnection.keyPair,
            })
          } else {
            console.log("no connection url found")
          }
        } else if (this.activeConnection?.connectionUrl) {
          this.connectToBridge(this.activeConnection.connectionUrl, {
            skipCreateHander: !this.refreshed,
            existingKeyPair: this.activeConnection.keyPair,
          })

          if (this.refreshed) this.refreshed = false
        }
      }
    } catch (error) {
      console.log("Error in setupBridgeDiscovery:", error)
    } finally {
      console.timeEnd("setupBridgeDiscovery")
    }
  }

  async connectToBridge(connectionUrl: string, options: ConnectBridgeOptions): Promise<boolean> {
    console.time("connectToBridge")
    console.log("Connecting to bridge: ", connectionUrl, options)
    try {
      // If we're already processing requests, avoid interrupting
      if (this.queue.length > 0) {
        console.log("queue is not empty, skipping reconnection: ", this.queue)
        return true
      }

      const keyPair: KeyPair | undefined = options.newConnection
        ? await generateECDHKeyPair()
        : options.existingKeyPair

      if (!keyPair) {
        console.error("No key pair found")
        return false
      }

      console.time("connect")
      const connection = await this.bridgeSubscriber.connect(connectionUrl, {
        keyPair,
        skipCreateHander: options.skipCreateHander,
      })
      console.timeEnd("connect")

      const topic = connection.topic
      console.log("Connected to bridge on topic: ", topic, "connection: ", connection)

      // Set the active connection
      this.activeConnection = {
        topic,
        connectionUrl,
        keyPair,
        isSecureChannelEstablished: true,
        sendSecureMessage: connection.sendSecureMessage,
      }

      // Save the updated connections to localStorage
      if (options.newConnection) {
        this.saveActiveConnectionToStorage()
      }

      if (options.skipCreateHander && this.listeningTopic === topic) {
        console.log(`Already listening for events on topic ${topic}, skipping listener setup`)
        return true
      }

      this.listeningTopic = topic

      // Set up event listeners
      connection.onBridgeConnect((connectedTopic) => {
        console.log(`Bridge connected on topic: ${connectedTopic}`)
      })

      // Key for secure channel establishment
      connection.onSecureChannelEstablished(async () => {})

      console.log("starting onMessageReceived...")
      connection.onMessageReceived(async (message) => {
        // Handle hello message - this is part of initial connection
        if (message.method === "hello") return

        if (message.method === "DISCONNECT") {
          this.destroy()
          return
        }

        console.log("Received message on topic: ", topic, "method: ", message)

        // Handle WALLET_RPC message - this is the actual RPC request
        if (message.method === "WALLET_RPC" && message.params) {
          console.log("Received WALLET_RPC:", message.params)

          // Get the embedded RPC request
          const { id, method: rpcMethod, params } = message.params

          if (!rpcMethod) {
            console.error("Invalid WALLET_RPC format - missing method:", message)
            return
          }

          if (
            (this.isPopup && rpcMethod === "aztec_call") ||
            (!this.isPopup && rpcMethod !== "aztec_call")
          )
            return

          // Create properly formatted RPC request
          const rpcRequest: RpcRequest = {
            id: id || crypto.randomUUID(),
            method: rpcMethod,
            params: params || [],
          }

          await this.handleRpcRequest(rpcRequest)
          return
        }
      })

      if (this.isPopup) {
        await this.waitForSecureChannel(connection)
        await this.activeConnection.sendSecureMessage("ppp_ready", undefined)
      }

      return true
    } catch (error) {
      console.log("Failed to connect to bridge:", error)
      return false
    } finally {
      console.timeEnd("connectToBridge")
    }
  }

  //  1120.74 ms
  private async waitForSecureChannel(connection: BridgeConnectionResult): Promise<void> {
    console.time("waitForSecureChannel")

    // Immediate check - if already established, return immediately
    if (connection.isSecureChannelEstablished()) {
      console.timeEnd("waitForSecureChannel")
      return // It's already established, no need for delays
    }

    // Wait for the channel to be established using Promise.race to take the faster approach
    await Promise.race([
      // Approach 1: Use event listener (typically faster)
      new Promise<void>((resolve) => {
        connection.onSecureChannelEstablished(() => {
          // Only add a minimal delay (10ms) for state propagation
          setTimeout(resolve, 10)
        })
      }),

      // Approach 2: Use polling as backup with faster interval
      new Promise<void>((resolve) => {
        const channelCheckInterval = setInterval(() => {
          if (connection.isSecureChannelEstablished()) {
            clearInterval(channelCheckInterval)
            resolve()
          }
        }, 20) // Faster polling interval

        // Set a cleanup for the interval
        setTimeout(() => clearInterval(channelCheckInterval), 5000)
      }),
    ])

    // Final verification - just a quick check, no delay needed
    if (!connection.isSecureChannelEstablished()) {
      console.timeEnd("waitForSecureChannel")
      throw new Error("Secure channel could not be established")
    }

    console.timeEnd("waitForSecureChannel")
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

  private async handleRpcRequest(request: RpcRequest) {
    console.time("handleRpcRequest")
    if (!this.activeConnection) {
      console.error("No active connection")
      return
    }

    const topic = this.activeConnection.topic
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
    } finally {
      console.timeEnd("handleRpcRequest")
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
