import { BridgeInterface, Bridge } from "@obsidion/bridge"
import { useEffect, useState } from "react"
import { useSearchParams } from "react-router-dom"
import {
  NetworkStorage,
  UIManager,
  UIState,
  ObsidionRpcService,
  RpcRequest,
  RpcResponse,
  ConnectionStorage,
  AccountStorage,
  RpcQueueRequest,
} from "src/backend"
import { useAztecContext } from "src/contexts"

let hasAttemptedJoin = false

export function useObsidionBridge(isPopup: boolean) {
  const { obsidionWallet } = useAztecContext()
  const [obsidionRpcService, setObsidionRpcService] = useState<ObsidionRpcService | null>(null)
  const [searchParams] = useSearchParams()
  const [bridges, setBridges] = useState<Map<string, BridgeInterface>>(new Map())
  const [currentNetworkName, setCurrentNetworkName] = useState<string>("")
  const [uiState, setUiState] = useState<UIState>({ component: null })
  const [uiManager, setUiManager] = useState<UIManager | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const setupUiManager = async () => {
      // only set up ui manager if we are in a popup
      if (!isPopup) return

      setUiManager(new UIManager())
      const network = await NetworkStorage.get().getNetwork()
      if (network) {
        const networkName = network.type.charAt(0).toUpperCase() + network.type.slice(1)
        setCurrentNetworkName(networkName)
      }
    }
    setupUiManager()
  }, [isPopup])

  useEffect(() => {
    const setupObsidionRpcService = async () => {
      if (obsidionRpcService) return

      if (isPopup) {
        if (!uiManager) return

        setObsidionRpcService(new ObsidionRpcService(uiManager))
      } else {
        if (!obsidionWallet) return

        const accLen = await AccountStorage.get().getTotalAccountLen()
        if (accLen === 0) return
        setObsidionRpcService(new ObsidionRpcService())
      }
    }
    setupObsidionRpcService()
  }, [obsidionRpcService, uiManager, obsidionWallet, isPopup])

  useEffect(() => {
    if (!uiManager) return
    uiManager.on("stateChanged", setUiState)
    return () => {
      uiManager.removeListener("stateChanged", setUiState)
    }
  }, [uiManager])

  useEffect(() => {
    const loadBridges = async () => {
      if (!obsidionRpcService) return

      const uri = searchParams.get("uri")
      const isConnect = searchParams.get("is_connect")
        ? searchParams.get("is_connect") === "true"
        : false

      if (isPopup && uri) {
        if (!isConnect) {
          // check if uri exists in ConnectionStorage
          // TODO: not sure if throwing is enough.
          // better to show a message to the user?
          const connectionState = await ConnectionStorage.get().getConnectionState(uri)
          if (!connectionState) {
            setError("Connection not found")
            return
          }
        }

        await handleJoinBridge(obsidionRpcService, uri, isConnect)
      } else {
        console.log("Loading connections in useObsidionBridge...")
        await loadBridge(obsidionRpcService)
      }
    }

    loadBridges()
  }, [searchParams, obsidionRpcService, isPopup])

  const loadBridge = async (obsidionRpcService?: ObsidionRpcService) => {
    if (!obsidionRpcService) {
      console.log("loadBridge: obsidionRpcService undefined, creating new one")
      obsidionRpcService = new ObsidionRpcService()
      setObsidionRpcService(obsidionRpcService)
    }

    // Clean up expired connections (older than 24 hours) before loading
    const cleanedUpConnections = await ConnectionStorage.get().cleanupExpiredConnections()

    // Clean up any bridge state for the expired connections
    cleanedUpConnections.forEach((connectionString) => {
      if (bridges.has(connectionString)) {
        console.log(`Removing bridge state for expired connection: ${connectionString}`)
        setBridges((prev) => {
          const newMap = new Map(prev)
          newMap.delete(connectionString)
          return newMap
        })
      }

      // Clean up any queued requests for expired connections
      obsidionRpcService.cleanupConnectionRequests(connectionString)
    })

    const resumableConnectionIds = await ConnectionStorage.get().getResumableConnections()

    for (const connectionId of resumableConnectionIds) {
      await handleJoinBridge(obsidionRpcService, connectionId, false)
    }
  }

  const handleJoinBridge = async (
    obsidionRpcService: ObsidionRpcService,
    connectionString: string,
    newConnection: boolean,
  ) => {
    console.log("handleJoinBridge for ", connectionString, "newConnection", newConnection)

    if (bridges.has(connectionString)) {
      console.log("Connection already exists for", connectionString)
      return
    }

    try {
      if (hasAttemptedJoin) {
        console.log("hasAttemptedJoin", hasAttemptedJoin, "connectionString: ", connectionString)
        return
      }
      hasAttemptedJoin = true

      const connectionState = await ConnectionStorage.get().getConnectionState(connectionString)

      let keyPair = await ConnectionStorage.get().getGlobalKeyPair()

      const resume = connectionState?.remotePublicKey !== null && !newConnection

      const bridgeJoinner = await Bridge.join(connectionString, {
        keyPair: keyPair ?? undefined,
        resume,
      })

      setBridges((prev) => new Map(prev).set(connectionString, bridgeJoinner))

      const remotePublicKey = bridgeJoinner.getRemotePublicKey()

      bridgeJoinner.onSecureMessage(async (message: any) => {
        console.log("Message received on", connectionString, ":", message)

        if (message.method === "DISCONNECT") {
          console.log("Received DISCONNECT message for", connectionString)
          destroy(connectionString)
          return
        }

        if (message.method === "WALLET_RPC" && message.params) {
          console.log("Received WALLET_RPC on", connectionString, ":", message.params)

          const { id, method: rpcMethod, params } = message.params

          if (!rpcMethod) {
            console.error("Invalid WALLET_RPC format - missing method:", message)
            return
          }

          if ((isPopup && rpcMethod === "aztec_call") || (!isPopup && rpcMethod !== "aztec_call"))
            return

          const rpcRequest: RpcRequest = {
            id: id,
            method: rpcMethod,
            params: params || [],
          }

          const topic = remotePublicKey
          console.log(
            `Handling RPC request on topic ${topic} for connection ${connectionString}:`,
            remotePublicKey,
          )

          await obsidionRpcService.handleRpcRequest(rpcRequest, topic, connectionString)
        }
      })

      bridgeJoinner.onConnect(async () => {
        if (isPopup && resume) {
          await bridgeJoinner.sendMessage("popup_ready", undefined)
        }
      })

      bridgeJoinner.onSecureChannelEstablished(async () => {
        console.log("Secure channel established for", connectionString)
        if (!(await ConnectionStorage.get().getGlobalKeyPair())) {
          await ConnectionStorage.get().setGlobalKeyPair(bridgeJoinner.getKeyPair())
        }
        await ConnectionStorage.get().setRemotePublicKey(
          bridgeJoinner.connectionString,
          bridgeJoinner.getRemotePublicKey(),
        )
      })

      bridgeJoinner.onError((error: any) => {
        // Skip deletion for origin mismatch errors (these are often false positives due to message sender vs receiver origin)
        const isOriginMismatchError =
          typeof error === "string" && error.includes("does not match expected origin")

        if (!isOriginMismatchError) {
          console.log("Bridge error for", connectionString, ":", error)
          setBridges((prev) => {
            const newMap = new Map(prev)
            newMap.delete(connectionString)
            return newMap
          })
        }
      })

      return bridgeJoinner
    } catch (error: unknown) {
      console.error("Failed to join bridge for", connectionString, ":", error)
      console.log(`Error: ${error instanceof Error ? error.message : "Unknown error"}`)
    } finally {
      hasAttemptedJoin = false
    }
  }

  const handleSendResponseToHost = async (
    connectionString: string,
    requestId: string,
    result: any,
    _bridge?: BridgeInterface,
  ) => {
    console.log("handleSendResponseToHost for ", connectionString, "requestId", requestId)
    const bridge = _bridge ?? bridges.get(connectionString)

    if (!bridge) {
      console.error("No bridge found for connection", connectionString)
      return false
    }

    const params = {
      id: requestId,
      jsonrpc: "2.0",
      result: result,
    } satisfies RpcResponse

    const message = {
      method: "rpc_response",
      params,
    }

    console.log(
      `Sending response to app for request ${requestId} on connection ${connectionString}:`,
      result,
      message,
    )

    try {
      const res = await bridge.sendMessage(message.method, message.params)
      console.log("res: ", res)
      return res
    } catch (error) {
      console.error("Error sending response:", error)
      return false
    }
  }

  const sendErrorWhenNoConnection = async (error: string) => {
    if (!obsidionRpcService) {
      console.error("obsidionRpcService not found")
      return
    }

    const connectionString = searchParams.get("uri")
    if (!connectionString) {
      console.error("No connection string found")
      return
    }

    // First connect and instantiate bridge
    const bridge = await handleJoinBridge(obsidionRpcService, connectionString, false)
    if (!bridge) {
      console.error("No bridge found for connection", connectionString)
      return
    }

    // Wait for the bridge to be ready
    await new Promise((resolve) => setTimeout(resolve, 1000))

    // Handler function (define before registering)
    const queueHandler = async (queue: RpcQueueRequest[]) => {
      if (queue.length === 0) return

      const latestRequest = queue[queue.length - 1]
      const requestConnection = obsidionRpcService.getConnectionForRequest(latestRequest.requestId)
      if (requestConnection === connectionString) {
        // Remove the listener since we found our request
        obsidionRpcService.off("queueUpdated", queueHandler)

        const rpcError = {
          code: -32000,
          message: error,
        }

        try {
          await handleSendResponseToHost(
            connectionString,
            latestRequest.requestId as string,
            {
              error: rpcError,
            },
            bridge,
          )
        } catch (error) {
          console.error("Error sending response:", error)
        }

        // Clean up
        obsidionRpcService.removeFromQueue(latestRequest.requestId)
        latestRequest.promise.reject(error)
        obsidionRpcService.cleanupConnectionRequests(connectionString)
        await ConnectionStorage.get().removeConnectionState(connectionString)
      }
    }

    // Register the handler
    obsidionRpcService.on("queueUpdated", queueHandler)

    // Immediately check the current queue in case the event already happened
    if (obsidionRpcService.queue && obsidionRpcService.queue.length > 0) {
      queueHandler(obsidionRpcService.queue)
    }

    // Set a timeout to clean up if no request comes in
    setTimeout(() => {
      obsidionRpcService.off("queueUpdated", queueHandler)
      destroy(connectionString)
    }, 10000) // 10 second timeout
  }

  const destroy = async (connectionString: string) => {
    const bridge = bridges.get(connectionString)
    if (bridge) {
      setBridges((prev) => {
        const newMap = new Map(prev)
        newMap.delete(connectionString)
        return newMap
      })
    }

    // Clean up any queued requests for this connection
    if (obsidionRpcService) {
      obsidionRpcService.cleanupConnectionRequests(connectionString)
    }

    await ConnectionStorage.get().removeConnectionState(connectionString)
  }

  const destroyAll = async () => {
    setBridges(new Map())
    obsidionRpcService?.destroy()
    await ConnectionStorage.get().removeAllConnectionStates()
    await ConnectionStorage.get().removeGlobalKeyPair()
  }

  const getBridge = (connectionString: string): BridgeInterface | undefined => {
    return bridges.get(connectionString)
  }

  const getAllBridges = (): BridgeInterface[] => {
    return Array.from(bridges.values())
  }

  const getActiveConnectionStrings = (): string[] => {
    return Array.from(bridges.keys())
  }

  const getConnectionForRequest = (requestId: string): string | undefined => {
    return obsidionRpcService?.getConnectionForRequest(requestId)
  }

  return {
    bridge: bridges.size > 0 ? Array.from(bridges.values())[0] : null,
    bridges,
    getBridge,
    getAllBridges,
    getActiveConnectionStrings,
    getConnectionForRequest,
    obsidionRpcService,
    currentNetworkName,
    uiState,
    uiManager,
    error,
    setUiState,
    handleSendResponseToHost,
    loadBridge,
    destroyAll,
    destroy,
    sendErrorWhenNoConnection,
  }
}
