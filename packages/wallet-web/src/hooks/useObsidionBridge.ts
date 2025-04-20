import { BridgeInterface, Bridge, KeyPair } from "@obsidion/bridge"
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
} from "src/backend"
import { useNetworkContext } from "src/contexts"

let hasAttemptedJoin = false

export function useObsidionBridge(isPopup: boolean) {
  const { pxe } = useNetworkContext()
  const [obsidionRpcService, setObsidionRpcService] = useState<ObsidionRpcService | null>(null)
  const [searchParams] = useSearchParams()
  const [bridge, setBridge] = useState<BridgeInterface | null>(null)

  const [currentNetworkName, setCurrentNetworkName] = useState<string>("")
  const [uiState, setUiState] = useState<UIState>({ component: null })
  const [uiManager, setUiManager] = useState<UIManager | undefined>(undefined)

  useEffect(() => {
    if (!isPopup) return

    setUiManager(new UIManager())
    const network = NetworkStorage.getNetworkSync()
    if (network) {
      const networkName = network.type.charAt(0).toUpperCase() + network.type.slice(1)
      setCurrentNetworkName(networkName)
    }
  }, [isPopup])

  useEffect(() => {
    if (obsidionRpcService || !pxe) return

    if (!isPopup) {
      const accLen = AccountStorage.getTotalAccountLen()
      if (accLen === 0) return
    }

    setObsidionRpcService(new ObsidionRpcService(uiManager))
  }, [obsidionRpcService, uiManager, pxe])

  useEffect(() => {
    if (!uiManager) return
    uiManager.on("stateChanged", setUiState)
    return () => {
      uiManager.removeListener("stateChanged", setUiState)
    }
  }, [uiManager])

  useEffect(() => {
    if (!obsidionRpcService || !pxe || uiState.component === "AccountNotFound" || bridge) return

    // Get URI from query parameters on page load
    const uriParam = searchParams.get("uri")
    console.log("uriParam", uriParam)

    if (isPopup && uriParam) {
      handleJoinBridge(obsidionRpcService, uriParam, true)
    } else {
      loadBridge(obsidionRpcService)
    }
  }, [searchParams, obsidionRpcService, bridge, pxe, uiState, isPopup])

  const loadBridge = async (obsidionRpcService?: ObsidionRpcService) => {
    if (!obsidionRpcService) {
      obsidionRpcService = new ObsidionRpcService()
      setObsidionRpcService(obsidionRpcService)
    }

    const storedConnectionState = ConnectionStorage.getCurrentConnectionId()
    console.log("storedConnectionState", storedConnectionState)

    if (storedConnectionState) {
      handleJoinBridge(obsidionRpcService, storedConnectionState, false)
    }
  }

  const handleJoinBridge = async (
    obsidionRpcService: ObsidionRpcService,
    connectionString: string,
    newConnection: boolean,
  ) => {
    console.log("handleJoinBridge", connectionString, "newConnection", newConnection)
    try {
      if (hasAttemptedJoin) return
      hasAttemptedJoin = true

      const connectionState = ConnectionStorage.getConnectionState(connectionString)
      console.log("connectionState", connectionState)

      let keyPair: KeyPair | null = null
      if (connectionState && connectionState.keyPair) {
        console.log("using existing keyPair")
        keyPair = connectionState.keyPair
      }

      const resume = connectionState?.remotePublicKey !== null && !newConnection
      console.log("resume", resume)

      if (!resume) {
        ConnectionStorage.setCurrentConnectionId(connectionString)
      }

      const bridgeJoinner = await Bridge.join(connectionString, {
        keyPair: keyPair ?? undefined,
        resume,
      })
      setBridge(bridgeJoinner)
      console.log("Bridge joined successfully", bridgeJoinner)

      // Save remote public key. if not found, fetch it from local storage
      const remotePublicKey = bridgeJoinner.getRemotePublicKey()

      // Listen for messages
      bridgeJoinner.onSecureMessage(async (message: any) => {
        console.log("Message received:", message)

        if (message.method === "DISCONNECT") {
          console.log("Received DISCONNECT message")
          destroy(bridgeJoinner.connectionString)
          return
        }

        if (message.method === "WALLET_RPC" && message.params) {
          console.log("Received WALLET_RPC:", message.params)

          // Get the embedded RPC request
          const { id, method: rpcMethod, params } = message.params

          if (!rpcMethod) {
            console.error("Invalid WALLET_RPC format - missing method:", message)
            return
          }

          if ((isPopup && rpcMethod === "aztec_call") || (!isPopup && rpcMethod !== "aztec_call"))
            return

          // Create properly formatted RPC request
          const rpcRequest: RpcRequest = {
            id: id,
            method: rpcMethod,
            params: params || [],
          }

          const topic = remotePublicKey
          console.log(`Handling RPC request on topic ${topic}:`, remotePublicKey)

          await obsidionRpcService.handleRpcRequest(rpcRequest, topic)
        } else {
          console.log("Non-RPC message:", message)
        }
      })

      // Listen for connection events
      bridgeJoinner.onConnect(async () => {
        console.log("Connected to bridge")
        if (isPopup && resume) {
          console.log("sending popup_ready")
          await bridgeJoinner.sendMessage("popup_ready", undefined)
        }
      })

      bridgeJoinner.onSecureChannelEstablished(() => {
        console.log("Secure channel established")
        ConnectionStorage.setKeyPair(bridgeJoinner.connectionString, bridgeJoinner.getKeyPair())
        ConnectionStorage.setRemotePublicKey(
          bridgeJoinner.connectionString,
          bridgeJoinner.getRemotePublicKey(),
        )
      })

      bridgeJoinner.onError((error: any) => {
        console.log("Bridge error:", error)
      })
    } catch (error: unknown) {
      console.error("Failed to join bridge:", error)
      console.log(`Error: ${error instanceof Error ? error.message : "Unknown error"}`)
    } finally {
      hasAttemptedJoin = false
    }
  }

  const handleSendResponseToHost = async (
    bridge: BridgeInterface,
    requestId: string,
    result: any,
  ) => {
    console.log("handleSendResponseToHost", requestId, result)
    if (!bridge) {
      console.log("bridge not found")
      return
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

    console.log("message", message)

    try {
      return await bridge.sendMessage(message.method, message.params)
    } catch (error) {
      console.error("Error sending response:", error)
      return false
    }
  }

  const destroy = (connectionString: string) => {
    setBridge(null)
    obsidionRpcService?.destroy()

    console.log("destroying connection", connectionString)
    ConnectionStorage.removeCurrentConnectionId()
    ConnectionStorage.removeConnectionState(connectionString)
  }

  const destroyAll = () => {
    setBridge(null)
    obsidionRpcService?.destroy()
    ConnectionStorage.removeCurrentConnectionId()
    ConnectionStorage.removeAllConnectionStates()
  }

  return {
    bridge,
    obsidionRpcService,
    currentNetworkName,
    uiState,
    uiManager,
    setUiState,
    handleSendResponseToHost,
    loadBridge,
    destroyAll,
  }
}
